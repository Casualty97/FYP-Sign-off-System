// Owner: Role 3, Jun Kai.
// Unit tests for AIOps part 2, the advisor (backend/features/aiops/advisor.js). No Ollama: the model is a fake.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const realAdvisor = require('../../backend/features/aiops/advisor');
// each test sets the AI switches itself (all on unless it says otherwise), never this PC's own ai-settings.json
const advisor = { ...realAdvisor, createAdvisor: (options) => realAdvisor.createAdvisor({ aiAllOn: () => true, ...options }) };
const { memoryStore } = require('../../backend/features/aiops/incidents');

const NOW = Date.UTC(2026, 10, 12, 6, 0);
const iso = (ms) => new Date(ms).toISOString();
const ON = () => ({ enabled: true, advisor: { enabled: true, model: 'qwen2.5:3b' } });
const GOOD = { summary: 'The disk is filling up.', causes: [{ cause: 'Photos piling up', likelihood: 'high' }], action: 'run-archive-now', why: 'It frees space.' };

async function openIncident(store, fields = {}) {
    const id = await store.insert({ fingerprint: 'disk:filling:-', detector: 'disk', kind: 'filling', severity: 'warn', status: 'open', title: 'Disk full in 9 days',
        explanation: 'Growing 2 GB a day.', evidence: { metric: 'disk', value: 91, unit: '%', points: [{ t: NOW - 60000, v: 90 }, { t: NOW, v: 91 }] },
        opened_at: iso(NOW - 600000), last_seen_at: iso(NOW), ...fields });
    await store.addEvent(id, 'opened', { severity: 'warn' }, iso(NOW - 600000));
    return id;
}

// waits until the advisor's queue is empty (it answers in the background)
async function idle(a) {
    for (let i = 0; i < 100; i++) {
        const s = a.getStatus();
        if (s.busy === null && s.queued === 0) return;
        await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('the advisor did not finish');
}

test('the prompt holds only the incident: its numbers, the last values, its timeline and earlier examples', () => {
    const incident = { detector: 'disk', kind: 'filling', subject: null, severity: 'warn', status: 'open', title: 'Disk full in 9 days', explanation: 'x',
        opened_at: iso(NOW), last_seen_at: iso(NOW), occurrences: 3,
        evidence: { metric: 'disk', value: 91, unit: '%', names: ['a', 'b'], points: Array.from({ length: 30 }, (_, i) => ({ t: i, v: i })) } };
    const events = [{ at: iso(NOW), type: 'opened' }, { at: iso(NOW), type: 'advice', detail: { summary: 'old' } }];
    const examples = [1, 2, 3, 4].map((n) => ({ title: `Earlier ${n}`, resolved_at: iso(NOW), resolved_by: 'auto', resolve_note: null }));
    const prompt = advisor.buildPrompt(incident, events, examples);
    const facts = JSON.parse(prompt.user);
    assert.equal(facts.incident.evidence.value, 91);
    assert.equal(facts.incident.evidence.points, undefined, 'the long point list stays out');
    assert.deepEqual(facts.incident.evidence.lastValues, [18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
    assert.deepEqual(facts.timeline.map((e) => e.type), ['opened'], 'earlier advice is not fed back');
    assert.equal(facts.earlierIncidents.length, 3);
    for (const key of Object.keys(advisor.ACTIONS)) assert.ok(prompt.system.includes(`- ${key}:`), `the step list names ${key}`);
});

test('the answer is checked: three causes at most, a known step, texts cut to size', () => {
    const advice = advisor.parseAdvice(JSON.stringify({
        summary: 'S'.repeat(500), causes: ['plain text cause', { cause: 'b', likelihood: 'HIGH' }, { cause: 'c', likelihood: 'certain' }, { cause: 'd' }],
        action: 'format-the-disk', why: 'because'
    }));
    assert.equal(advice.summary.length, 400);
    // no history check: the model may not rank any cause above "possible"
    assert.deepEqual(advice.causes, [{ cause: 'plain text cause', likelihood: 'medium' }, { cause: 'b', likelihood: 'medium' }, { cause: 'c', likelihood: 'medium' }]);
    assert.equal(advice.action, 'none', 'a step that is not on the list becomes none');
    assert.equal(advisor.parseAdvice(JSON.stringify(GOOD)).action, 'run-archive-now');
    const echoed = advisor.parseAdvice(JSON.stringify({ summary: 's', causes: ['Photos piling up', 'close-heavy-apps: Close programs that use a lot of CPU or memory on the server PC', 'review-server-log'] }));
    assert.deepEqual(echoed.causes.map((c) => c.cause), ['Photos piling up'], 'a step copied into the causes is dropped');
    assert.equal(advisor.parseAdvice('not json'), null);
    assert.equal(advisor.parseAdvice('[1, 2]'), null);
    assert.equal(advisor.parseAdvice(JSON.stringify({ action: 'none' })), null, 'no summary and no cause is no advice');
});

test('the model is told never to have a program closed, and a sentence that still says so is left out', () => {
    const prompt = advisor.buildPrompt({ detector: 'spike', kind: 'high', subject: 'cpu' }).system;
    assert.match(prompt, /Never tell anyone to close, end or stop a program or a service/);
    assert.doesNotMatch(prompt, /Close programs/i);
    const summaryOf = (summary) => advisor.parseAdvice({ summary, causes: ['a cause'], action: 'none', why: '' }).summary;
    assert.equal(summaryOf('The PC is busy. Close programs that use a lot of CPU or memory on the server PC. Wait a bit.'), 'The PC is busy. Wait a bit.');
    for (const text of ['Close the heavy apps to free CPU.', 'You should end the Chrome process', 'Ending the busiest program frees the CPU.', 'Unneeded programs should be closed.', 'Stop the MySQL service!',
        'Shut down other software.', 'Consider closing any unused browser tabs, then wait.', 'Terminate Node.js.', 'Kill the task.', 'Quit Teams.']) {
        assert.equal(summaryOf(text), '', text);
    }
    for (const text of ['CPU is close to its limit because many apps run.', 'Do not close any program.', "Don't end the MySQL process.", 'Never stop a service without asking IT.', 'The kiosk server process stopped.',
        'By the end of the day the process used 90%.', 'Look at which programs use the most CPU.', 'Two sentences.  With   spaces kept.']) {
        assert.equal(summaryOf(text), text);
    }
    const advice = advisor.parseAdvice({ summary: 'Busy.', causes: ['Close the other programs', { cause: 'Many apps are open. End those apps.', likelihood: 'low' }], action: 'close-heavy-apps', why: 'Closing programs frees the CPU. It is busy.' });
    assert.deepEqual([advice.causes, advice.why], [[{ cause: 'Many apps are open.', likelihood: 'low' }], 'It is busy.']);
    assert.equal(advisor.parseAdvice({ summary: 'Close all programs.', causes: [], action: 'none' }), null, 'nothing left: the rules answer instead');
    // the built in advice never needs the filter
    for (const [detector, kind, subject] of [['spike', 'high', 'cpu'], ['drift', 'rising', 'memory'], ['services', 'down', 'database'], ['services', 'slow', 'database'], ['disk', 'full'], ['tablets', 'offline'], ['logs', 'burst']]) {
        const rule = { source: 'llm', ...advisor.ruleAdvice({ detector, kind, subject }) };
        assert.equal(advisor.shownAdvice(rule), rule, detector);
    }
});

test('advice saved before is shown without "close the programs" too, and the saved event is not changed', () => {
    const saved = { source: 'llm', summary: 'The PC is busy. Close programs that use a lot of CPU.', causes: [{ cause: 'End the other apps', likelihood: 'medium' }, { cause: 'A scan', likelihood: 'low' }], action: 'close-heavy-apps', why: 'Ending programs helps.', actionText: 'Close programs that use a lot of CPU or memory on the server PC' };
    const copy = structuredClone(saved);
    const shown = advisor.shownAdvice(saved);
    assert.deepEqual(shown, { ...saved, summary: 'The PC is busy.', causes: [{ cause: 'A scan', likelihood: 'low' }], why: '', actionText: advisor.ACTIONS['close-heavy-apps'] });
    assert.deepEqual(saved, copy);
    const rules = advisor.shownAdvice({ source: 'rules', summary: 's', causes: [{ cause: 'a', likelihood: 'high' }], action: 'close-heavy-apps', actionText: saved.actionText });
    assert.deepEqual([rules.causes[0].likelihood, rules.actionText], ['medium', advisor.ACTIONS['close-heavy-apps']]);
    assert.equal(advisor.shownAdvice({ source: 'llm', summary: 's', action: 'gone-step', actionText: 'An old step' }).actionText, 'An old step');
});

test('rule-based advice fits each detector, and every step it names is on the list', () => {
    const step = (detector, kind, subject = null) => advisor.ruleAdvice({ detector, kind, subject }).action;
    assert.equal(step('disk', 'full'), 'free-disk-space');
    assert.equal(step('disk', 'filling'), 'run-archive-now');
    assert.equal(step('services', 'down', 'database'), 'check-mysql');
    assert.equal(step('services', 'slow', 'database'), 'check-mysql');
    assert.equal(step('services', 'down', 'kiosk'), 'restart-kiosk-server');
    assert.equal(step('services', 'down', 'email'), 'check-mail-login');
    assert.equal(step('tablets', 'offline', 'tab-1'), 'check-tablet');
    assert.equal(step('tablets', 'all-offline'), 'check-tablet');
    assert.equal(step('logs', 'burst'), 'review-server-log');
    assert.equal(step('drift', 'rising', 'disk'), 'run-archive-now');
    assert.equal(step('drift', 'rising', 'memory'), 'restart-kiosk-server');
    assert.equal(step('spike', 'high', 'cpu'), 'close-heavy-apps');
    assert.equal(step('test', 'sample'), 'none');
    for (const detector of ['disk', 'services', 'tablets', 'logs', 'drift', 'spike', 'timeOfDay', 'test', 'other']) {
        const advice = advisor.ruleAdvice({ detector, kind: 'x', subject: 'kiosk' });
        assert.ok(Object.hasOwn(advisor.ACTIONS, advice.action), `${detector}: ${advice.action} is on the list`);
        assert.ok(advice.summary && advice.causes.length >= 1);
    }
});

test('Ollama is asked in JSON mode, and its failures come back as errors', async () => {
    let sent = null;
    const ok = async (url, options) => { sent = { url, body: JSON.parse(options.body) }; return { ok: true, json: async () => ({ message: { content: JSON.stringify(GOOD) } }) }; };
    const advice = await advisor.askOllama({ url: 'http://ollama', model: 'qwen2.5:3b', prompt: { system: 's', user: 'u' }, fetchImpl: ok });
    assert.equal(advice.action, 'run-archive-now');
    assert.equal(sent.url, 'http://ollama/api/chat');
    assert.deepEqual([sent.body.format, sent.body.stream, sent.body.model, sent.body.messages.length], ['json', false, 'qwen2.5:3b', 2]);
    const missing = async () => ({ ok: false, status: 404, json: async () => ({}) });
    await assert.rejects(advisor.askOllama({ url: 'u', model: 'm', prompt: { system: '', user: '' }, fetchImpl: missing }), /404 \(is the model m pulled\?\)/);
    const nonsense = async () => ({ ok: true, json: async () => ({ message: { content: 'hello' } }) });
    await assert.rejects(advisor.askOllama({ url: 'u', model: 'm', prompt: { system: '', user: '' }, fetchImpl: nonsense }), /expected shape/);
    const slow = (url, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    await assert.rejects(advisor.askOllama({ url: 'u', model: 'm', prompt: { system: '', user: '' }, fetchImpl: slow, timeoutMs: 20 }), /no answer within/);
});

test('an open incident gets advice once after each new step; a failing model gives rule-based advice', async () => {
    const store = memoryStore();
    let now = NOW;
    let calls = 0;
    const a = advisor.createAdvisor({ store, settings: ON, now: () => now, ask: async () => { calls++; return { ...GOOD }; } });
    const id = await openIncident(store);
    assert.equal(await a.sweep(), 1);
    await idle(a);
    let advice = (await store.events(id)).filter((e) => e.type === 'advice');
    assert.equal(advice.length, 1);
    assert.deepEqual([advice[0].detail.source, advice[0].detail.model, advice[0].detail.action, advice[0].detail.actionText], ['llm', 'qwen2.5:3b', 'run-archive-now', advisor.ACTIONS['run-archive-now']]);
    now += 60000;
    assert.equal(await a.sweep(), 0, 'nothing new happened, so no second question');
    await store.addEvent(id, 'severity', { from: 'warn', to: 'critical' }, iso(now));
    now += 1000;
    assert.equal(await a.sweep(), 1, 'a raised severity asks again');
    await idle(a);
    assert.equal(calls, 2);

    const failing = advisor.createAdvisor({ store, settings: ON, now: () => now, ask: async () => { throw new Error('connect ECONNREFUSED'); } });
    const other = await openIncident(store, { fingerprint: 'services:down:database', detector: 'services', kind: 'down', subject: 'database', title: 'Database down' });
    failing.request(other);
    await idle(failing);
    advice = (await store.events(other)).filter((e) => e.type === 'advice');
    assert.deepEqual([advice[0].detail.source, advice[0].detail.model, advice[0].detail.action, advice[0].detail.fallbackReason], ['rules', null, 'check-mysql', 'connect ECONNREFUSED']);
    assert.equal(failing.getStatus().lastSource, 'rules');
});

test('switched off it asks nothing but the rules still answer; "Ask again" waits 30 s; a resolved incident gets no advice', async () => {
    const store = memoryStore();
    let now = NOW;
    const id = await openIncident(store);
    let offAsked = 0;
    const off = advisor.createAdvisor({ store, settings: () => ({ enabled: true, advisor: { enabled: false } }), now: () => now, ask: async () => { offAsked++; return GOOD; }, aiAllOn: () => true });
    assert.equal(off.getStatus().mayAsk, false);
    assert.equal(await off.sweep(), 1, 'the sweep still queues the incident for rule advice');
    await idle(off);
    const ruled = (await store.events(id)).filter((e) => e.type === 'advice');
    assert.equal(offAsked, 0, 'the model was not asked');
    assert.deepEqual([ruled.length, ruled[0].detail.source, ruled[0].detail.advisorOff, ruled[0].detail.fallbackReason], [1, 'rules', true, advisor.ADVISOR_OFF]);
    assert.equal(off.request(id, { force: true }).queued, false, '"Ask again" right after the rule advice waits');
    now += 30000;
    assert.equal(off.request(id, { force: true }).queued, true, 'the route no longer refuses with the adviser off');
    await idle(off);
    assert.equal(offAsked, 0);
    const masterOff = advisor.createAdvisor({ store, settings: () => ({ enabled: false, advisor: { enabled: true } }), now: () => now, ask: async () => GOOD });
    assert.equal(masterOff.request(id).queued, true, 'Anomaly detection off leaves the advisor on: it has its own switch');
    await idle(masterOff);

    const a = advisor.createAdvisor({ store, settings: ON, now: () => now, ask: async () => GOOD });
    assert.equal(a.request(id, { force: true }).queued, true);
    await idle(a);
    now += 5000;
    assert.deepEqual(a.request(id, { force: true }), { queued: false, reason: 'soon' });
    now += 30000;
    assert.equal(a.request(id, { force: true }).queued, true);
    await idle(a);

    await store.update(id, { status: 'resolved', resolved_at: iso(now), resolved_by: 'auto' });
    const before = (await store.events(id)).length;
    now += 60000;
    a.request(id, { force: true });
    await idle(a);
    assert.equal((await store.events(id)).length, before, 'nothing added to a resolved incident');
});

test('with Local AI models off Ollama is never asked: the advice is rule-based and says why', async () => {
    const store = memoryStore();
    let asked = 0;
    const a = advisor.createAdvisor({ store, settings: () => ({ enabled: true, localAi: false, advisor: { enabled: true, model: 'qwen2.5:3b' } }), now: () => NOW, ask: async () => { asked++; return GOOD; } });
    assert.equal(a.getStatus().localAi, false);
    assert.equal(a.getStatus().on, true, 'the advisor itself stays on');
    const id = await openIncident(store);
    assert.equal(await a.sweep(), 1);
    await idle(a);
    const advice = (await store.events(id)).filter((e) => e.type === 'advice');
    assert.equal(asked, 0, 'the model was not asked');
    assert.deepEqual([advice[0].detail.source, advice[0].detail.model, advice[0].detail.localAiOff, advice[0].detail.fallbackReason], ['rules', null, true, advisor.LOCAL_AI_OFF]);
    assert.equal(advice[0].detail.action, 'run-archive-now', 'the rule-based step for a filling disk');
    assert.equal(advisor.createAdvisor({ store, settings: ON, ask: async () => GOOD }).getStatus().localAi, true, 'on unless exactly false');
});

// a fake model that answers only when the test lets it
function heldModel() {
    const calls = [];
    const ask = () => new Promise((resolve) => calls.push(() => resolve(GOOD)));
    const until = async (n) => { for (let i = 0; i < 100 && calls.length < n; i++) await new Promise((r) => setImmediate(r)); assert.equal(calls.length, n, `the model was asked ${n} time(s)`); };
    return { calls, ask, until };
}

for (const [name, turnOff] of [
    ['the adviser switch', (s) => { s.advisor.enabled = false; }],
    ['the AI Settings switch for all AI', (s) => { s.all = false; }]
]) {
    test(`${name} turned off while the model answers: the answer is dropped and the rules answer`, async () => {
        const store = memoryStore();
        const s = { enabled: true, all: true, advisor: { enabled: true, model: 'qwen2.5:3b' } };
        const model = heldModel();
        const a = advisor.createAdvisor({ store, settings: () => s, now: () => NOW, ask: model.ask, aiAllOn: () => s.all });
        const id = await openIncident(store);
        a.request(id);
        await model.until(1);
        turnOff(s);
        model.calls[0]();
        await idle(a);
        const advice = (await store.events(id)).filter((e) => e.type === 'advice');
        assert.deepEqual([advice.length, advice[0].detail.source, advice[0].detail.model, advice[0].detail.offDuring, advice[0].detail.fallbackReason],
            [1, 'rules', null, true, advisor.OFF_DURING]);
        assert.equal(advice[0].detail.action, 'run-archive-now', 'the rule step, not the model step');
    });
}

test('an incident queued before the adviser went off is not sent to the model', async () => {
    const store = memoryStore();
    const s = { enabled: true, advisor: { enabled: true, model: 'qwen2.5:3b' } };
    const model = heldModel();
    const a = advisor.createAdvisor({ store, settings: () => s, now: () => NOW, ask: model.ask, aiAllOn: () => true });
    const first = await openIncident(store);
    const second = await openIncident(store, { fingerprint: 'disk:filling:second' });
    a.request(first);
    a.request(second);
    await model.until(1);
    s.advisor.enabled = false;
    model.calls[0]();
    await idle(a);
    assert.equal(model.calls.length, 1, 'the queued incident did not reach the model');
    const second0 = (await store.events(second)).filter((e) => e.type === 'advice')[0];
    assert.deepEqual([second0.detail.source, second0.detail.advisorOff, second0.detail.fallbackReason], ['rules', true, advisor.ADVISOR_OFF]);
    s.advisor.enabled = true;
    assert.equal(a.getStatus().mayAsk, true, 'switched on again, the model may be asked');
});

test('the stores hand the advisor earlier examples nobody marked wrong and the newest advice per incident', async () => {
    const store = memoryStore();
    const a = await store.insert({ fingerprint: 'disk:full:-', detector: 'disk', kind: 'full', title: 'A', status: 'resolved', resolved_at: iso(NOW - 2000) });
    const b = await store.insert({ fingerprint: 'disk:full:-', detector: 'disk', kind: 'full', title: 'B', status: 'resolved', resolved_at: iso(NOW - 1000), verdict: 'correct' });
    await store.insert({ fingerprint: 'disk:full:-', detector: 'disk', kind: 'full', title: 'C', status: 'resolved', resolved_at: iso(NOW), verdict: 'false-alarm' });
    await store.insert({ fingerprint: 'logs:burst:-', detector: 'logs', kind: 'burst', title: 'D', status: 'resolved', resolved_at: iso(NOW), verdict: 'correct' });
    await store.insert({ fingerprint: 'disk:full:-', detector: 'disk', kind: 'full', title: 'E', status: 'resolved', resolved_at: iso(NOW - 500), verdict: 'not-useful' });
    await store.insert({ fingerprint: 'disk:full:-', detector: 'disk', kind: 'full', title: 'F', status: 'open', opened_at: iso(NOW) });
    assert.deepEqual((await store.examples('disk', 3)).map((i) => i.title), ['B', 'A'],
        'resolved ones of that detector with no verdict or an old Correct, newest first; False alarm, Not useful and open ones stay out');
    assert.deepEqual((await store.examples('disk', 3, b)).map((i) => i.title), ['A']);
    await store.addEvent(a, 'advice', { summary: 'first' }, iso(NOW - 500));
    await store.addEvent(a, 'advice', { summary: 'second' }, iso(NOW));
    await store.addEvent(b, 'opened', {}, iso(NOW));
    const latest = await store.latestEvents([a, b, 999], 'advice');
    assert.deepEqual(Object.keys(latest).map(Number), [a]);
    assert.equal(latest[a].detail.summary, 'second');
    assert.deepEqual(await store.latestEvents([], 'advice'), {});
});

// an investigation the way maintenance/evidence.js gives it (here: whether the condition was there at this incident):
// one finding that fits as a cause, four that do not (missing here, less often and missing, less often and there, not
// recorded) and one that only passed
const part = (yes, no, unknown = 0) => ({ yes, no, unknown });
const REPORT = {
    state: 'findings', episodes: 25, incidents: 31, groupMinutes: 30, normal: 2747, need: { episodes: 8, normal: 30 }, tests: 9,
    control: { repeats: 20, seed: 1, ran: 20, runsWithAPass: 1, trusted: true },
    factors: [
        { key: 'wake', text: 'The PC had just woken up', finding: true, pass: true, more: true, here: true, all: { incidents: part(11, 7, 7), normal: part(88, 2659) },
            older: { incidents: part(7, 5, 4), normal: part(60, 1800) }, newer: { incidents: part(4, 2, 3), normal: part(28, 859) }, p: 0.000012345, guard: { result: 'holds', bins: [] } },
        { key: 'memory', text: 'Memory was above its usual level', finding: true, pass: true, more: true, here: false, all: { incidents: part(9, 7), normal: part(300, 2447) } },
        { key: 'cpu', text: 'CPU was busy', finding: true, pass: true, more: false, here: false, all: { incidents: part(1, 20, 4), normal: part(900, 1847) } },
        { key: 'tablets', text: 'Every tablet was connected', finding: true, pass: true, more: false, here: true, all: { incidents: part(2, 19), normal: part(1500, 1247) } },
        { key: 'disk', text: 'Disk use was above its usual level', finding: true, pass: true, more: true, here: null, all: { incidents: part(8, 10), normal: part(200, 2547) } },
        { key: 'night', text: 'It was night', time: true, finding: false, pass: true, more: true, here: true, all: { incidents: part(5, 20), normal: part(100, 2647) } }
    ]
};

test('the history check keeps only the patterns seen more often that were there at this incident, and counts the rest', () => {
    assert.equal(advisor.historyOf(null), null);
    assert.equal(advisor.historyOf({}), null);
    assert.equal(advisor.historyOf({ state: 'skipped', reason: 'database-slow' }), null, 'a history left unread gives the model nothing');
    const h = advisor.historyOf(REPORT);
    assert.equal(h.checked, 'findings');
    assert.deepEqual([h.episodesOfThisKind, h.incidentsInThem, h.normalMoments], [25, 31, 2747], 'the counts are named per grouped episode');
    assert.equal(h.episodeMeans, 'incidents of this kind within 30 minutes of each other count as one episode');
    assert.deepEqual(h.patterns, [{
        key: 'wake', condition: 'The PC had just woken up', direction: 'more often before incidents',
        beforeEpisodes: '11 of 18', atNormalMoments: '88 of 2747',
        olderPart: { beforeEpisodes: '7 of 12', atNormalMoments: '60 of 1860' },
        newerPart: { beforeEpisodes: '4 of 6', atNormalMoments: '28 of 887' },
        chance: 0.000012, timeOfDayCheck: 'holds'
    }],
        'the unknown ones left out of the counts; missing here, less often (there or not) and not recorded are no cause');
    assert.equal(h.otherPatterns, 4, 'the time of day factor that only passed is not a finding');
    assert.equal(h.conditionsCompared, 9);
    assert.deepEqual(h.control, { shuffledRuns: 20, runsThatFoundAPattern: 1, trusted: true });
    // a report without the checks still gives a readable pattern
    const bare = advisor.historyOf({ state: 'findings', factors: [{ key: 'wake', text: 'Woke', finding: true, more: true, here: true, all: { incidents: part(3, 1), normal: part(1, 9) } }] });
    assert.deepEqual([bare.patterns[0].olderPart, bare.patterns[0].chance, bare.patterns[0].timeOfDayCheck], [{ beforeEpisodes: 'not counted', atNormalMoments: 'not counted' }, null, 'not-checked']);
    assert.equal(bare.control, undefined);
    assert.equal(bare.conditionsCompared, undefined);
    // a control that failed or could not be made sends no pattern, even from a report that still marks one as found
    for (const trusted of [false, null]) {
        const h = advisor.historyOf({ ...REPORT, control: { ...REPORT.control, trusted } });
        assert.deepEqual(h.patterns, [], 'trusted ' + trusted);
        assert.equal(h.control.trusted, trusted);
    }
    const thin =advisor.historyOf({ state: 'not-enough-history', episodes: 3, normal: 40, need: { episodes: 8, normal: 30 } });
    assert.equal(thin.patterns, undefined);
    assert.match(thin.note, /needs 8 episodes and 30 normal moments/);
    assert.deepEqual(advisor.historyOf({ state: 'no-cause-found', episodes: 20, normal: 900, factors: [] }).patterns, []);
});

test('the prompt carries the history and the rules that keep a pattern from being called a cause', () => {
    const incident = { detector: 'services', kind: 'slow', subject: 'database', severity: 'warn', status: 'open', title: 'Database slow', opened_at: iso(NOW), evidence: {} };
    const plain = advisor.buildPrompt(incident, [], []);
    assert.equal(JSON.parse(plain.user).history, undefined);
    assert.ok(!plain.system.includes('history:'), 'no history rules without a history check');
    const withIt = advisor.buildPrompt(incident, [], [], advisor.historyOf(REPORT));
    assert.deepEqual(JSON.parse(withIt.user).history.patterns.map((p) => p.condition), ['The PC had just woken up']);
    assert.ok(!withIt.user.includes('CPU was busy') && !withIt.user.includes('Every tablet'), 'a condition that is no cause never reaches the model');
    assert.match(withIt.system, /does not prove that the condition causes/);
    assert.match(withIt.system, /Never name any other condition from the history as a cause/);
    assert.match(withIt.system, /The counts are per episode, not per incident/);
    assert.equal(JSON.parse(withIt.user).history.patterns[0].timeOfDayCheck, 'holds');
    assert.match(withIt.system, /never to add a cause/);
});

test('rule-based advice puts only the patterns that were there first, with both counts', () => {
    const base = advisor.ruleAdvice({ detector: 'services', kind: 'slow', subject: 'database' });
    const advice = advisor.withHistory(base, advisor.historyOf(REPORT));
    assert.equal(advice.causes.length, 3);
    assert.match(advice.causes[0].cause, /^The PC had just woken up: seen more often before incidents like this \(11 of 18 episodes, against 88 of 2747 normal moments\)\. A pattern, not proof$/);
    assert.equal(advice.causes[0].likelihood, 'medium');
    assert.ok(!advice.causes.some((c) => /Memory was above|CPU was busy|Every tablet|Disk use/.test(c.cause)), 'missing, less often or not recorded is not a cause');
    assert.deepEqual(advice.causes.slice(1), base.causes.slice(0, 2));
    assert.equal(advice.action, base.action, 'the step stays the rule-based one');
    assert.equal(advisor.withHistory(base, null), base);
    assert.equal(advisor.withHistory(base, advisor.historyOf({ state: 'no-cause-found', factors: [] })), base);
    const long = advisor.withHistory(base, advisor.historyOf({ state: 'findings', factors: [{ ...REPORT.factors[0], text: 'x'.repeat(300) }] }));
    assert.ok(long.causes[0].cause.length <= 200, 'within the cause size');
    assert.match(long.causes[0].cause, /^x+: seen more often before incidents like this \(11 of 18 episodes, against 88 of 2747 normal moments\)\. A pattern, not proof$/, 'a long condition is cut, never the counts');
});

test('the model cannot raise a cause the history did not find to "most likely"', async () => {
    const history = advisor.historyOf(REPORT);
    const answer = (causes) => JSON.stringify({ summary: 's', causes, action: 'none' });
    const made = advisor.parseAdvice(answer([{ cause: 'A made up cause', likelihood: 'high' }]), history);
    assert.deepEqual(made.causes, [{ cause: 'A made up cause', likelihood: 'medium' }]);
    // a cause that names a pattern the history found keeps its level, and comes first
    const mixed = advisor.parseAdvice(answer([
        { cause: 'Photos piling up', likelihood: 'high' },
        { cause: 'The PC had just woken up (seen before 11 of 18 incidents)', likelihood: 'high' },
        { cause: 'Low disk', likelihood: 'low' }
    ]), history);
    assert.deepEqual(mixed.causes.map((c) => [c.cause.slice(0, 18), c.likelihood]), [['The PC had just wo', 'high'], ['Photos piling up', 'medium'], ['Low disk', 'low']]);
    // a short cause inside a pattern is no match, and a condition the history did not keep as a pattern is no match
    assert.equal(advisor.parseAdvice(answer([{ cause: 'woken', likelihood: 'high' }]), history).causes[0].likelihood, 'medium');
    assert.equal(advisor.parseAdvice(answer([{ cause: 'Memory was above its usual level', likelihood: 'high' }]), history).causes[0].likelihood, 'medium');
    // a common fragment of a longer pattern is no match either, and no history at all keeps nothing at high
    const cpu = { patterns: [{ condition: 'CPU use was high for most of the half hour before' }] };
    assert.equal(advisor.parseAdvice(answer([{ cause: 'for most of the half hour before', likelihood: 'high' }]), cpu).causes[0].likelihood, 'medium');
    assert.equal(advisor.parseAdvice(answer([{ cause: 'CPU use was high for most of the half hour', likelihood: 'high' }]), cpu).causes[0].likelihood, 'high');
    assert.equal(advisor.parseAdvice(answer([{ cause: 'The PC had just woken up', likelihood: 'high' }])).causes[0].likelihood, 'medium');
    // the advisor stores the lowered level, also when the answer did not come through parseAdvice
    const store = memoryStore();
    const a = advisor.createAdvisor({ store, settings: ON, now: () => NOW, history: async () => REPORT, ask: async () => ({ ...GOOD }) });
    const id = await openIncident(store, { fingerprint: 'disk:filling:z' });
    a.request(id);
    await idle(a);
    const stored = (await store.events(id)).filter((e) => e.type === 'advice')[0].detail;
    assert.deepEqual([stored.source, stored.causes[0].likelihood], ['llm', 'medium']);
});

test('the advisor asks for the history of each incident and still answers when it cannot be read', async () => {
    const store = memoryStore();
    const prompts = [];
    let asked = 0;
    const a = advisor.createAdvisor({ store, settings: ON, now: () => NOW, history: async (incident) => { asked++; assert.equal(incident.detector, 'disk'); return REPORT; }, ask: async ({ prompt }) => { prompts.push(prompt); return GOOD; } });
    const id = await openIncident(store);
    a.request(id);
    await idle(a);
    assert.equal(asked, 1);
    assert.equal(JSON.parse(prompts[0].user).history.patterns[0].condition, 'The PC had just woken up');
    let advice = (await store.events(id)).filter((e) => e.type === 'advice');
    assert.deepEqual([advice[0].detail.source, advice[0].detail.historyChecked], ['llm', 'findings']);

    const offline = advisor.createAdvisor({ store, settings: ON, now: () => NOW, history: async () => REPORT, ask: async () => { throw new Error('connect ECONNREFUSED'); } });
    const other = await openIncident(store, { fingerprint: 'disk:filling:x' });
    offline.request(other);
    await idle(offline);
    advice = (await store.events(other)).filter((e) => e.type === 'advice');
    assert.equal(advice[0].detail.source, 'rules');
    assert.match(advice[0].detail.causes[0].cause, /^The PC had just woken up/);

    const broken = advisor.createAdvisor({ store, settings: ON, now: () => NOW, history: async () => { throw new Error('table missing'); }, ask: async () => GOOD });
    const third = await openIncident(store, { fingerprint: 'disk:filling:y' });
    const warn = console.warn;
    const warned = [];
    console.warn = (line) => warned.push(line);
    try { broken.request(third); await idle(broken); } finally { console.warn = warn; }
    advice = (await store.events(third)).filter((e) => e.type === 'advice');
    assert.deepEqual([advice[0].detail.source, advice[0].detail.historyChecked], ['llm', undefined], 'advice without the history check');
    assert.match(warned[0], /history for incident \d+ could not be read: table missing/);
});
test('the adviser counts as off unless its switch is saved as exactly true', async () => {
    const aiopsSettings = require('../../backend/features/aiops/settings');
    assert.equal(aiopsSettings.DEFAULTS.advisor.enabled, false, 'a fresh install starts with the adviser off');
    for (const stored of [{}, { advisor: {} }, { advisor: { enabled: 'true' } }, { advisor: { enabled: 1 } }, { advisor: null }]) {
        assert.equal(aiopsSettings.repair(stored).advisor.enabled, false, JSON.stringify(stored));
    }
    assert.equal(aiopsSettings.repair({ advisor: { enabled: true } }).advisor.enabled, true, 'a saved true stays on');
    for (const s of [{ enabled: true }, { enabled: true, advisor: { model: 'qwen2.5:3b' } }, { enabled: true, advisor: { enabled: 'yes' } }]) {
        const store = memoryStore();
        let asked = 0;
        const a = advisor.createAdvisor({ store, settings: () => s, now: () => NOW, ask: async () => { asked++; return GOOD; } });
        assert.equal(a.getStatus().mayAsk, false, JSON.stringify(s));
        const id = await openIncident(store);
        a.request(id);
        await idle(a);
        const advice = (await store.events(id)).filter((e) => e.type === 'advice');
        assert.deepEqual([asked, advice[0].detail.source, advice[0].detail.advisorOff], [0, 'rules', true], JSON.stringify(s));
    }
});

test('AI switched off while the model answers stops the running question, not only its answer', async () => {
    const store = memoryStore();
    const s = { enabled: true, all: true, advisor: { enabled: true, model: 'qwen2.5:3b' } };
    let seen = null;
    // a model that never answers by itself: only the stop signal ends the question
    const ask = ({ signal }) => new Promise((resolve, reject) => {
        seen = signal;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    const a = advisor.createAdvisor({ store, settings: () => s, now: () => NOW, ask, aiAllOn: () => s.all, watchMs: 5 });
    const id = await openIncident(store);
    a.request(id);
    for (let i = 0; i < 100 && !seen; i++) await new Promise((r) => setImmediate(r));
    assert.ok(seen, 'the question reached the model');
    assert.equal(seen.aborted, false, 'nothing stops it while AI stays on');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(seen.aborted, false, 'still running after several checks while AI is on');
    s.all = false;
    for (let i = 0; i < 200 && !seen.aborted; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(seen.aborted, true, 'the running question was stopped');
    await idle(a);
    const advice = (await store.events(id)).filter((e) => e.type === 'advice');
    assert.deepEqual([advice.length, advice[0].detail.source, advice[0].detail.offDuring, advice[0].detail.fallbackReason], [1, 'rules', true, advisor.OFF_DURING]);
});

test('askOllama gives up as soon as its stop signal fires and says AI was switched off, not that time ran out', async () => {
    const stop = new AbortController();
    let fetched = false;
    const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => {
        fetched = true;
        const fail = () => { const e = new Error('The operation was aborted'); e.name = 'AbortError'; reject(e); };
        // like fetch: a signal that already fired rejects at once
        if (signal.aborted) fail();
        else signal.addEventListener('abort', fail, { once: true });
    });
    const pending = advisor.askOllama({ url: 'http://127.0.0.1:1', model: 'm', prompt: { system: 's', user: 'u' }, fetchImpl, signal: stop.signal });
    await new Promise((r) => setImmediate(r));
    assert.equal(fetched, true);
    stop.abort();
    await assert.rejects(pending, { message: advisor.OFF_DURING });
    const already = new AbortController();
    already.abort();
    await assert.rejects(advisor.askOllama({ url: 'http://127.0.0.1:1', model: 'm', prompt: { system: 's', user: 'u' }, fetchImpl, signal: already.signal }), { message: advisor.OFF_DURING });
});
// <Jun Kai end>

// <Jun Kai start>
test('rule advice never calls a cause it did not check "most likely", and the mail summary follows the check', () => {
    const kinds = { disk: ['full', 'filling'], services: ['down', 'slow'], tablets: ['offline', 'all-offline'], logs: ['burst', 'new'], drift: ['rising'], spike: ['high'], timeOfDay: ['high'], test: ['sample'], other: ['x'] };
    const subjects = ['database', 'kiosk', 'email', 'disk', 'memory', 'cpu', 'tab-1', null];
    let seen = 0;
    for (const [detector, list] of Object.entries(kinds)) {
        for (const kind of list) {
            for (const subject of subjects) {
                const advice = advisor.ruleAdvice({ detector, kind, subject });
                for (const c of advice.causes) {
                    seen++;
                    assert.ok(['medium', 'low'].includes(c.likelihood), `${detector}/${kind}/${subject}: "${c.cause}" is ${c.likelihood}`);
                }
            }
        }
    }
    assert.ok(seen > 50, `every combination was looked at (${seen} causes)`);
    const mail = (summary) => advisor.ruleAdvice({ detector: 'services', kind: 'down', subject: 'email', evidence: { summary } });
    assert.match(mail('Cannot reach the mail server').summary, /cannot be reached/);
    assert.ok(!mail('Cannot reach the mail server').causes.some((c) => /password/i.test(c.cause)), 'an unreachable server is not blamed on the password');
    assert.match(mail('Cannot log in to the mail server').summary, /cannot log in/);
    assert.match(advisor.ruleAdvice({ detector: 'services', kind: 'down', subject: 'email', evidence: JSON.stringify({ summary: 'Cannot reach the mail server' }) }).summary, /cannot be reached/, 'evidence as saved text works too');
    assert.match(mail('').summary, /keeps failing/, 'no check text: no claim about which part failed');
    assert.ok(!advisor.ruleAdvice({ detector: 'services', kind: 'slow', subject: 'database' }).causes.some((c) => /stopped/.test(c.cause)), 'a slow database is not called stopped');
});

test('rule advice saved with "high" is shown as "medium", the model\'s capped answer is shown as saved', () => {
    const saved = { source: 'rules', summary: 's', causes: [{ cause: 'a', likelihood: 'high' }, { cause: 'b', likelihood: 'low' }], action: 'none' };
    const shown = advisor.shownAdvice(saved);
    assert.deepEqual(shown.causes.map((c) => c.likelihood), ['medium', 'low']);
    assert.equal(saved.causes[0].likelihood, 'high', 'the saved event itself is not changed');
    const llm = { source: 'llm', causes: [{ cause: 'a pattern it named', likelihood: 'high' }] };
    assert.equal(advisor.shownAdvice(llm), llm);
    assert.equal(advisor.shownAdvice(null), null);
});
// <Jun Kai end>
