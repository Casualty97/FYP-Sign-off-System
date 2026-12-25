// Owner: Role 3, Jun Kai.
// The incident workflow in the four AI states: every AI feature off (a fresh install), AI on, AI on but the model
// cannot answer (not running, or too slow) and AI switched off while the model is answering. The runner, the
// detectors, the incident store, the advisor, the fixer and the AI Settings store are the real code; the database, the
// health runs, the model and the kiosk start are fakes, so these tests say nothing about a real Ollama or a real PC.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const incidents = require('../../backend/features/aiops/incidents');
const settings = require('../../backend/features/aiops/settings');
const fixes = require('../../backend/features/aiops/fixes');
const advisorModule = require('../../backend/features/aiops/advisor');
const { createRunner } = require('../../backend/features/aiops/engine');
const { createOutage } = require('../../backend/features/aiops/outage');
const { createRestarts } = require('../../backend/features/aiops/starterRestarts');
const { createPutBacks } = require('../../backend/features/aiops/updatePutBacks');
const { createStore } = require('../../backend/features/aiSettings/store');
const { writeJsonAtomic } = require('../../backend/core/jsonFile');

const ROOT = path.resolve(__dirname, '..', '..');
const START = Date.parse('2026-11-11T02:00:00Z'); // 10:00 in Singapore
const MINUTE = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const flush = () => new Promise((resolve) => setImmediate(resolve));
const hourAt = (offset) => `${String((new Date(START).getHours() + 24 + offset) % 24).padStart(2, '0')}:00`;
// a policy that keeps the kiosk on for the whole test, so the kiosk check is not muted as quiet hours
const ON_NOW = { id: 1, schedule_name: 'Opening hours', action: 'active', is_active: true, schedule_type: 'daily', start_time: hourAt(-3), end_time: hourAt(9) };
const kioskRun = (ms, status) => ({ at: iso(ms), results: [{ key: 'kiosk', status, latencyMs: 3, summary: status === 'down' ? 'No answer: ECONNREFUSED' : 'fine' }] });
const MODEL_ANSWER = { summary: 'The kiosk server program is not running', causes: [{ cause: 'The kiosk server stopped', likelihood: 'high' }], action: 'restart-kiosk-server', why: 'Nothing answers on the kiosk port' };

// aiFile: null is a fresh install (no ai-settings.json yet). model(args): what the fake model does when it is asked.
// refused(file): whether a write of that file fails
function setup({ aiFile = null, model = async () => MODEL_ANSWER, refused = () => false } = {}) {
    let t = START;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-modes-'));
    const aiPath = path.join(dir, 'ai-settings.json');
    if (aiFile) fs.writeFileSync(aiPath, JSON.stringify(aiFile));
    // the incident settings file in memory; null: not written yet, as on a fresh install
    let aiopsFile = null;
    const aiopsStore = { note: () => ({ problem: null, held: false, builtIn: false }), partProblem: () => null, read: () => (aiopsFile ? JSON.parse(JSON.stringify(aiopsFile)) : null), write: (value) => { aiopsFile = JSON.parse(JSON.stringify(value)); } };
    const writeJson = (file, value) => { if (refused(path.basename(file))) throw new Error('no space left (test)'); writeJsonAtomic(file, value); };
    const ai = createStore({ file: () => aiPath, aiops: aiopsStore, writeJson });
    const incidentSettings = () => settings.repair(aiopsFile || {});
    const calls = { asked: [], starts: 0 };
    const w = { healthRuns: [] };
    const store = incidents.memoryStore();
    const db = { all: (sql, params, callback) => callback(null, []) };
    let advisor = null;
    let fixer = null;
    const runner = createRunner({
        db: () => db,
        store: () => store,
        recorder: () => ({ start() {}, runs: () => w.healthRuns.slice(), latest: () => null, getStatus: () => ({ lastRunAt: null, lastError: null, runCount: 0 }) }),
        hardware: () => ({ read: () => ({ intervalSeconds: 60 }) }),
        control: () => ({ readModeConfig: () => ({ mode: 'manual', kioskClosed: null }), readSchedulesConfig: () => ({ schedules: [ON_NOW] }) }),
        env: () => ({}),
        tabletNames: () => ({ all: () => ({}) }),
        settings: incidentSettings,
        audit: () => {},
        files: () => [path.join(dir, 'app-events-server.jsonl'), path.join(dir, 'app-events-kiosk.jsonl')],
        now: () => new Date(t),
        outage: () => createOutage({ file: path.join(dir, 'aiops-outage.json') }),
        restarts: () => { const kept = createRestarts({ file: path.join(dir, 'starter-restarts.json') }); return { ...kept, ready: (o) => kept.ready({ bornMs: START, ...o }) }; },
        putBacks: () => createPutBacks({ file: path.join(dir, 'update-putbacks.json') }),
        faultMail: () => ({ sweep: async () => 0, getStatus: () => ({}) }),
        // the real advisor with the real AI Settings switch; only the model is a fake that counts its questions
        advisor: (s, current) => {
            advisor = advisorModule.createAdvisor({
                store: s, settings: current, aiAllOn: ai.allOn, now: () => t,
                ask: (args) => { calls.asked.push(args); return model(args); }
            });
            return advisor;
        },
        // the real fixer; the kiosk start is a fake that starts nothing
        fixer: (s, current) => {
            fixer = fixes.createFixer({
                store: s, settings: current,
                actions: { 'start-kiosk': async () => { calls.starts++; return { success: true, message: 'Server started successfully' }; } },
                stillNeeded: { 'start-kiosk': async () => true },
                allowAuto: () => true, lastAttempt: () => 0, noteAttempt: () => {}, gapMs: () => 0,
                automation: () => 'on', audit: () => {}, now: () => new Date(t)
            });
            return fixer;
        }
    });
    return {
        runner, store, ai, calls, world: w, incidentSettings,
        advisor: () => advisor, fixer: () => fixer,
        now: () => t,
        advance: (ms) => { t += ms; },
        async minutes(n, each = () => {}) { for (let i = 0; i < n; i++) { t += MINUTE; each(); await runner.runNow(); } },
        // the kiosk health check fails every minute until a Kiosk server down incident is open; returns it
        async kioskDown() {
            await this.minutes(6); // past the start grace
            for (let i = 0; i < 10; i++) {
                await this.minutes(1, () => w.healthRuns.push(kioskRun(t, 'down')));
                const open = (await store.listOpen()).find((x) => x.fingerprint === 'services:down:kiosk');
                if (open) return open;
            }
            throw new Error('no Kiosk server down incident opened');
        },
        advice: async (id) => (await store.events(id)).filter((e) => e.type === 'advice').map((e) => e.detail),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
    };
}

// waits until the advisor has nothing left to do (it works through its queue in the background)
async function settled(s) {
    for (let i = 0; i < 200 && s.advisor() && (s.advisor().getStatus().busy !== null || s.advisor().getStatus().queued); i++) await flush();
    await flush();
}

// the incident card's fix offer and whether the fix would run by itself, as the page and the fixer see them
const fixView = (s, incident) => {
    const offer = fixes.describeFix(incident, s.incidentSettings(), s.fixer());
    return { key: offer.key, mode: offer.mode, offered: offer.offered, auto: fixes.autoDue(incident, offer.mode, s.now(), 0) };
};

test('Mode 1, a fresh install: the model is never asked, the incident gets the rules advice, and an approved fix still runs', async () => {
    const s = setup();
    try {
        const incident = await s.kioskDown();
        await settled(s);
        assert.equal(s.calls.asked.length, 0, 'no question to the model with every AI feature off');
        const [advice] = await s.advice(incident.id);
        assert.equal(advice.source, 'rules');
        assert.equal(advice.localAiOff, true, 'the advice says why the model was not asked');
        assert.equal(advice.action, 'restart-kiosk-server', 'the rules still point at the kiosk server');
        assert.deepEqual(fixView(s, incident), { key: 'start-kiosk', mode: 'ask', offered: true, auto: false });

        // the AI Settings page reads the file once: the takeover writes every switch off, the adviser's too
        assert.deepEqual(s.ai.saved(), { all: false, reportModels: false, pledgeCheck: false, translate: false, incidentAdvisor: false });
        assert.equal(s.ai.ollamaInUse(), false);

        assert.deepEqual(await s.fixer().run(incident.id, 'start-kiosk', 'systemadmin'), { started: true, done: false });
        await flush();
        assert.equal(s.calls.starts, 1, 'the fix does not need AI');
    } finally { s.cleanup(); }
});

test('Mode 2, AI switched on: the model is asked once about the same incident, and the fix offer and its mode stay the same', async () => {
    const off = setup();
    const on = setup({ aiFile: { all: false } });
    try {
        on.ai.save({ all: true, incidentAdvisor: true });
        assert.equal(on.ai.on('incidentAdvisor'), true);
        const before = await off.kioskDown();
        const incident = await on.kioskDown();
        await settled(off);
        await settled(on);

        assert.equal(on.calls.asked.length, 1);
        const asked = on.calls.asked[0];
        assert.match(asked.prompt.user, /Kiosk server down/, 'the model gets the incident the detectors found');
        const [advice] = await on.advice(incident.id);
        assert.equal(advice.source, 'llm');
        assert.equal(advice.action, 'restart-kiosk-server');

        // the incident itself and the fix offer do not depend on who wrote the advice
        const same = (x) => [x.fingerprint, x.severity, x.title, x.opened_at, x.status];
        assert.deepEqual(same(incident), same(before));
        assert.deepEqual(fixView(on, incident), fixView(off, before));
        assert.equal(fixView(on, incident).auto, false, 'switching AI on does not make the fix run by itself');
        await on.minutes(10, () => on.world.healthRuns.push(kioskRun(on.now(), 'down')));
        assert.equal(on.calls.starts, 0, 'the AI advice starts nothing: a person still approves the fix');
    } finally { off.cleanup(); on.cleanup(); }
});

test('Mode 3, AI on but the model is not running or too slow: the rules answer, the status names the failure, and the fix still runs', async () => {
    const refused = async () => { throw Object.assign(new Error('fetch failed: connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' }); };
    // the real Ollama call with a fake network that never answers, and a 20 ms limit in place of 120 s
    const hangs = (url, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    const slow = (args) => advisorModule.askOllama({ ...args, fetchImpl: hangs, timeoutMs: 20 });
    for (const [name, model, reason] of [['not running', refused, /ECONNREFUSED/], ['too slow', slow, /no answer within/]]) {
        const s = setup({ aiFile: { all: true }, model });
        try {
            s.ai.save({ incidentAdvisor: true });
            const incident = await s.kioskDown();
            for (let i = 0; i < 20 && !(await s.advice(incident.id)).length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
            await settled(s);
            assert.equal(s.calls.asked.length, 1, `${name}: asked once`);
            const [advice] = await s.advice(incident.id);
            assert.equal(advice.source, 'rules', name);
            assert.match(advice.fallbackReason, reason, `${name}: the advice says why`);
            assert.match(s.advisor().getStatus().lastError, reason, `${name}: the adviser status names the failure`);
            assert.deepEqual(fixView(s, incident), { key: 'start-kiosk', mode: 'ask', offered: true, auto: false }, name);
            await s.fixer().run(incident.id, 'start-kiosk', 'systemadmin');
            await flush();
            assert.equal(s.calls.starts, 1, `${name}: the fix does not wait for the model`);
        } finally { s.cleanup(); }
    }
});

// AI is switched off in three ways: in the settings file, and when that cannot be written, in the small file next to it
// or in the memory of the server
const switchedOffDuring = (cannotWrite, by) => async () => {
    let broken = false;
    let release = null;
    let held = false;
    const model = async () => {
        if (!held) return MODEL_ANSWER;
        return new Promise((resolve) => { release = () => resolve(MODEL_ANSWER); });
    };
    const s = setup({ aiFile: { all: true }, model, refused: (file) => broken && cannotWrite.includes(file) });
    try {
        s.ai.save({ incidentAdvisor: true });
        const incident = await s.kioskDown();
        await settled(s);
        assert.deepEqual((await s.advice(incident.id)).map((a) => a.source), ['llm']);

        held = true;
        s.advance(advisorModule.AGAIN_AFTER_MS);
        assert.equal(s.advisor().request(incident.id, { force: true }).queued, true, "Ask again on the incident card");
        await flush();
        assert.equal(s.calls.asked.length, 2, 'the second question is with the model');
        broken = true;
        assert.equal(s.ai.save({ all: false }).held, by); // switched off on the AI Settings page in the meantime
        release();
        await settled(s);
        const advice = await s.advice(incident.id);
        assert.deepEqual(advice.map((a) => a.source), ['llm', 'rules'], 'the earlier AI advice stays as it was given');
        assert.equal(advice[1].offDuring, true);
        assert.equal(advice[1].fallbackReason, advisorModule.OFF_DURING);

        // a later Ask again and the sweeps after new checks do not reach the model
        s.advance(advisorModule.AGAIN_AFTER_MS);
        assert.equal(s.advisor().request(incident.id, { force: true }).queued, true);
        await s.minutes(3, () => s.world.healthRuns.push(kioskRun(s.now(), 'down')));
        await settled(s);
        assert.equal(s.calls.asked.length, 2, 'nothing new is sent to the model');
        assert.equal((await s.advice(incident.id)).at(-1).localAiOff, true);
        await s.fixer().run(incident.id, 'start-kiosk', 'systemadmin');
        await flush();
        assert.equal(s.calls.starts, 1, 'the fix still runs with AI switched off');
    } finally { s.cleanup(); }
};
for (const [name, cannotWrite, by] of [
    ['', [], null],
    [' (the settings file cannot be written)', ['ai-settings.json'], 'file'],
    [' (no file can be written)', ['ai-settings.json', 'ai-settings-off.json'], 'memory']
]) {
    test(`Mode 4, AI switched off while the model answers${name}: that answer is dropped, nothing new is asked, and the earlier AI advice keeps its source`, switchedOffDuring(cannotWrite, by));
}

test('Mode 4 on the incident file: advice the model gave before the switch went off is still shown as the AI adviser\'s, and the later rules advice says why', () => {
    // the timeline of the incident file (frontend/admin/js/maintenanceIncidents.js) without the page: miBind() is left out
    const source = fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', 'maintenanceIncidents.js'), 'utf8')
        .split(/\r?\n/).filter((line) => line.trim() !== 'miBind();').join('\n');
    const page = vm.createContext({ console });
    vm.runInContext(`${source}\nthis.miFileSteps = miFileSteps;`, page, { filename: 'maintenanceIncidents.js' });
    const steps = page.miFileSteps({ id: 1, detector: 'services', kind: 'down', subject: 'kiosk' }, { events: [
        { type: 'advice', at: iso(START + 5 * MINUTE), detail: { source: 'llm' } },
        { type: 'advice', at: iso(START + 9 * MINUTE), detail: { source: 'rules', offDuring: true, fallbackReason: advisorModule.OFF_DURING } },
        { type: 'advice', at: iso(START + 10 * MINUTE), detail: { source: 'rules', localAiOff: true } }
    ] }).map((step) => step[2]);
    const shown = JSON.parse(JSON.stringify(steps)); // made inside the page context
    assert.deepEqual(shown, [
        'The AI adviser looked at it and gave its causes',
        'The adviser used its built in rules, because AI was switched off while the model was answering',
        'The adviser used its built in rules, because the local AI is switched off'
    ]);
});

test('Mode 1 by design: the detectors, the forecasts, the incident file and the fixes do not load the AI switches or the adviser', () => {
    const noAi = [
        'backend/features/aiops/detectors.js', 'backend/features/aiops/fixes.js', 'backend/features/aiops/incidents.js',
        'backend/features/aiops/reliability.js', 'backend/features/aiops/verifyFix.js', 'backend/features/hardware/forecast.js',
        'backend/features/maintenance/outlook.js', 'backend/features/maintenance/signOffTrend.js', 'backend/features/hardware/diskTrend.js', 'backend/features/maintenance/evidence.js', 'backend/features/maintenance/playback.js',
        'backend/features/maintenance/dependencies.js', 'backend/features/maintenance/incidentFile.js', 'backend/features/maintenance/predict.js'
    ];
    const aiRequire = /require\(\s*['"][^'"]*(aiSettings\/|\/advisor['"])/;
    let read = 0;
    for (const file of noAi) {
        const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
        read++;
        assert.doesNotMatch(text, aiRequire, `${file} loads an AI module`);
    }
    assert.equal(read, noAi.length);
    // the search finds the two places that do load them, so a miss above is a real miss
    assert.match(fs.readFileSync(path.join(ROOT, 'backend/features/aiops/engine.js'), 'utf8'), aiRequire);
    assert.match(fs.readFileSync(path.join(ROOT, 'backend/features/aiops/settings.js'), 'utf8'), aiRequire);
});
// <Jun Kai end>
