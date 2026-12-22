// Owner: Role 3, Jun Kai.
// Unit tests for the AI Settings page's switches (backend/features/aiSettings/store.js) and the pledge check gate.
// Every store here works on a file in the system's temp folder and a fake incident settings object, so the real
// backend/data files are never read or written. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const vm = require('vm');
const aiSettings = require('../../backend/features/aiSettings/store');

// a store on a temp file, with incident settings kept in memory
function setup(aiopsStart = { localAi: true, advisor: { enabled: true, model: 'qwen2.5:3b' } }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-settings-'));
    const file = path.join(dir, 'ai-settings.json');
    let aiops = JSON.parse(JSON.stringify(aiopsStart));
    const fake = { read: () => aiops, write: (next) => { aiops = JSON.parse(JSON.stringify(next)); } };
    const store = aiSettings.createStore({ file: () => file, aiops: fake });
    return { store, file, aiops: () => aiops, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const ALL_ON = { all: true, reportModels: true, pledgeCheck: true, translate: true, incidentAdvisor: true };
const ALL_OFF = { all: false, reportModels: false, pledgeCheck: false, translate: false, incidentAdvisor: false };

test('a PC with no settings file starts with every AI feature off, the advisor too, and writes the file', () => {
    const t = setup();
    try {
        assert.deepEqual(t.store.saved(), ALL_OFF);
        assert.deepEqual(JSON.parse(fs.readFileSync(t.file, 'utf8')), { all: false, reportModels: false, pledgeCheck: false, translate: false });
        assert.equal(t.aiops().advisor.enabled, false, 'the advisor switch in the incident settings is written off too');
        for (const key of ['incidentAdvisor', 'reportModels', 'pledgeCheck', 'translate']) assert.equal(t.store.on(key), false, key);
        assert.equal(t.store.ollamaInUse(), false);
        assert.equal(t.store.allOn(), false);
    } finally { t.done(); }
});

test('the old "Local AI models" switch is cleared when the file is made, and the model choice is kept', () => {
    const t = setup({ localAi: false, advisor: { enabled: true, model: 'gemma2:2b' } });
    try {
        assert.deepEqual(t.store.saved(), ALL_OFF);
        // the old switch is cleared so it can never block the advisor again
        assert.equal(t.aiops().localAi, true);
        assert.deepEqual(t.aiops().advisor, { enabled: false, model: 'gemma2:2b' });
    } finally { t.done(); }
});

test('the file is made once: a later read keeps what was saved', () => {
    const t = setup();
    try {
        t.store.read();
        t.store.save({ all: true, reportModels: true, incidentAdvisor: true });
        t.store.read();
        assert.equal(t.store.on('reportModels'), true);
        assert.equal(t.store.on('incidentAdvisor'), true);
        assert.equal(t.store.on('translate'), false);
        assert.equal(t.aiops().advisor.enabled, true);
    } finally { t.done(); }
});

test('an existing file is never changed by reads, and the advisor switch stored as on stays on', () => {
    const t = setup();
    try {
        const text = JSON.stringify({ all: true, reportModels: true, pledgeCheck: true, translate: true });
        fs.writeFileSync(t.file, text);
        for (let i = 0; i < 3; i++) {
            assert.deepEqual(t.store.saved(), ALL_ON);
            assert.equal(t.store.allOn(), true);
            assert.equal(t.store.on('translate'), true);
        }
        assert.equal(fs.readFileSync(t.file, 'utf8'), text);
        assert.equal(t.aiops().advisor.enabled, true, 'the incident settings are not touched');
        assert.equal(t.store.unreadable(), false);
    } finally { t.done(); }
});

test('the switch for all AI features turns every feature off and keeps each row as it was', () => {
    const t = setup();
    try {
        t.store.save(ALL_ON);
        t.store.save({ translate: false });
        const result = t.store.save({ all: false });
        assert.deepEqual(result.changed, [['all', false]]);
        for (const key of ['incidentAdvisor', 'reportModels', 'pledgeCheck', 'translate']) assert.equal(t.store.on(key), false, key);
        assert.equal(t.store.ollamaInUse(), false);
        t.store.save({ all: true });
        assert.equal(t.store.on('translate'), false, 'the row stays off');
        assert.equal(t.store.on('pledgeCheck'), true);
    } finally { t.done(); }
});

test('the advisor row is the advisor switch of the incident settings (one value, two pages)', () => {
    const t = setup();
    try {
        t.store.save(ALL_ON);
        const result = t.store.save({ incidentAdvisor: false });
        assert.deepEqual(result.changed, [['incidentAdvisor', false]]);
        assert.equal(t.aiops().advisor.enabled, false);
        assert.equal(JSON.parse(fs.readFileSync(t.file, 'utf8')).incidentAdvisor, undefined, 'not stored twice');
        t.aiops().advisor.enabled = true; // changed on the Incidents page
        assert.equal(t.store.on('incidentAdvisor'), true);
        assert.equal(t.store.ollamaInUse(), true);
    } finally { t.done(); }
});

test('allOn never writes: a missing file counts as off, a saved file is read', () => {
    const t = setup({ localAi: false, advisor: { enabled: true } });
    try {
        assert.equal(t.store.allOn(), false);
        assert.equal(fs.existsSync(t.file), false, 'no takeover from allOn');
        assert.equal(t.aiops().advisor.enabled, true);
        t.store.save({ all: true });
        assert.equal(t.store.allOn(), true);
        t.store.save({ all: false });
        assert.equal(t.store.allOn(), false);
    } finally { t.done(); }
});

test('a feature the store does not know is off, even with every switch on', () => {
    const t = setup();
    try {
        t.store.save(ALL_ON);
        for (const feature of ['faceCheck', 'all ', '__proto__', 'constructor', 'toString', '', undefined]) assert.equal(t.store.on(feature), false, String(feature));
        assert.equal(t.store.on('translate'), true);
    } finally { t.done(); }
});

test('only true or false for known switches is saved', () => {
    const t = setup();
    try {
        assert.equal(t.store.save({ translate: 'no' }).field, 'translate');
        assert.equal(t.store.save({ faceCheck: false }).field, 'faceCheck');
        assert.ok(t.store.save(null).error);
        assert.ok(t.store.save([true]).error);
        assert.deepEqual(t.store.save({}).changed, []);
        assert.equal(t.store.on('translate'), false);
    } finally { t.done(); }
});

test('a partly written file counts as off for what it does not say, or says with a value that is not true or false', () => {
    const t = setup();
    try {
        fs.writeFileSync(t.file, JSON.stringify({ all: true, translate: 'on', pledgeCheck: true, reportModels: 1 }));
        assert.deepEqual(t.store.read(), { all: true, reportModels: false, pledgeCheck: true, translate: false });
        assert.equal(t.store.unreadable(), false);
    } finally { t.done(); }
});

for (const [name, text] of [['text that is not JSON', '{"all": true, "translate": tru'], ['a list', '[true]'], ['null', 'null'], ['an empty file', '']]) {
    test(`a file holding ${name} counts as all off, is left as it is, and a save writes a new one`, (ctx) => {
        const t = setup();
        const quiet = ctx.mock.method(console, 'error', () => {});
        try {
            fs.writeFileSync(t.file, text);
            assert.deepEqual(t.store.saved(), { ...ALL_OFF, incidentAdvisor: true }, 'the advisor switch lives in the incident settings');
            for (const key of ['incidentAdvisor', 'reportModels', 'pledgeCheck', 'translate']) assert.equal(t.store.on(key), false, key);
            assert.equal(t.store.allOn(), false);
            assert.equal(t.store.unreadable(), true);
            assert.equal(fs.readFileSync(t.file, 'utf8'), text, 'not overwritten by a read');
            assert.equal(t.aiops().advisor.enabled, true, 'the incident settings are not touched');
            assert.equal(quiet.mock.calls.length, 1, 'warned once, not on every read');
            t.store.save({ all: true, translate: true });
            assert.equal(t.store.unreadable(), false);
            assert.deepEqual(JSON.parse(fs.readFileSync(t.file, 'utf8')), { all: true, reportModels: false, pledgeCheck: false, translate: true });
        } finally { t.done(); }
    });
}

test('pledgeEngine tells the mode and whether an online key is set, never the key', () => {
    assert.deepEqual(aiSettings.pledgeEngine({}), { mode: 'hybrid', provider: 'openai', onlineKey: false });
    const groq = aiSettings.pledgeEngine({ PLEDGE_SENTIMENT_MODE: 'Online', AI_SENTIMENT_PROVIDER: 'groq', GROQ_API_KEY: 'secret-value' });
    assert.deepEqual(groq, { mode: 'online', provider: 'groq', onlineKey: true });
    assert.ok(!JSON.stringify(groq).includes('secret-value'));
});

test('with the pledge check off, a pledge gets word rules only and nothing is sent online', async () => {
    const realOn = aiSettings.on;
    const realRequest = https.request;
    const saved = { mode: process.env.PLEDGE_SENTIMENT_MODE, key: process.env.OPENAI_API_KEY };
    let sent = 0;
    https.request = () => { sent++; throw new Error('no request may be made in this test'); };
    process.env.PLEDGE_SENTIMENT_MODE = 'online';
    process.env.OPENAI_API_KEY = 'test-only-not-a-key';
    try {
        const { analyzePledgeSentiment } = require('../../backend/features/feedback/pledgeSentiment');
        aiSettings.on = (feature) => feature !== 'pledgeCheck';
        const result = await analyzePledgeSentiment('I will try something this week');
        assert.equal(result.source, 'rules');
        assert.equal(sent, 0);
        // with the check on, the same pledge does go to the online service (the stub refuses it, so rules are the fallback)
        aiSettings.on = () => true;
        await analyzePledgeSentiment('I will try something this week');
        assert.equal(sent, 1);
    } finally {
        aiSettings.on = realOn;
        https.request = realRequest;
        if (saved.mode === undefined) delete process.env.PLEDGE_SENTIMENT_MODE; else process.env.PLEDGE_SENTIMENT_MODE = saved.mode;
        if (saved.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.key;
    }
});
test('an incident settings file without a saved true keeps the adviser off, even with every other AI switch on', () => {
    for (const start of [{ localAi: true, advisor: { model: 'qwen2.5:3b' } }, { localAi: true }, { localAi: true, advisor: { enabled: 'true' } }]) {
        const t = setup(start);
        try {
            fs.writeFileSync(t.file, JSON.stringify({ all: true, reportModels: true, pledgeCheck: true, translate: true }));
            assert.equal(t.store.saved().incidentAdvisor, false, JSON.stringify(start));
            assert.equal(t.store.on('incidentAdvisor'), false, JSON.stringify(start));
            assert.equal(t.store.on('reportModels'), true, 'the other switches still work');
        } finally {
            t.done();
        }
    }
});

// A store whose two writes can be made to fail: failOwn() for ai-settings.json, failAiops() for the incident settings.
function failingSetup({ own = null, aiopsStart, failOwn = () => false, failAiops = () => false }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-settings-fail-'));
    const file = path.join(dir, 'ai-settings.json');
    if (own) fs.writeFileSync(file, JSON.stringify(own));
    let aiops = JSON.parse(JSON.stringify(aiopsStart));
    const fake = {
        read: () => JSON.parse(JSON.stringify(aiops)),
        write: (next) => {
            if (failAiops()) throw new Error('the incident settings could not be written (test)');
            aiops = JSON.parse(JSON.stringify(next));
        }
    };
    const writeJson = (target, value) => {
        if (failOwn()) throw new Error('ai-settings.json could not be written (test)');
        fs.writeFileSync(target, JSON.stringify(value));
    };
    const ownText = () => {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') return null;
            throw error;
        }
    };
    const store = aiSettings.createStore({ file: () => file, aiops: fake, writeJson });
    return { store, file, ownText, aiops: () => aiops, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// the console.error lines written while fn runs
function quietErrors(fn) {
    const lines = [];
    const real = console.error;
    console.error = (...args) => lines.push(args.join(' '));
    try { fn(); } finally { console.error = real; }
    return lines;
}

const OWN_OFF = { all: false, reportModels: false, pledgeCheck: false, translate: false };
const MODEL = 'qwen2.5:3b';

test('a save that switches all AI on and the advisor off never leaves the advisor working when the advisor write fails', () => {
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: true, model: MODEL } }, failAiops: () => true });
    try {
        const before = t.ownText();
        assert.throws(() => t.store.save({ all: true, incidentAdvisor: false }), (error) => {
            assert.deepEqual(error.changed, [], 'nothing was saved');
            assert.equal(error.settings.all, false);
            return true;
        });
        assert.equal(t.ownText(), before, 'the switch for all AI was never written');
        assert.equal(t.store.allOn(), false);
        assert.equal(t.store.on('incidentAdvisor'), false);
    } finally { t.done(); }
});

test('the switch for all AI going on is written last: when that write fails, all AI stays off and the advisor switch saved before it is reported', () => {
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failOwn: () => true });
    try {
        assert.throws(() => t.store.save({ all: true, incidentAdvisor: true }), (error) => {
            assert.deepEqual(error.changed, [['incidentAdvisor', true]]);
            assert.deepEqual(error.settings, { ...ALL_OFF, incidentAdvisor: true });
            return true;
        });
        assert.equal(t.store.allOn(), false);
        assert.equal(t.store.on('incidentAdvisor'), false, 'saved on, but it only works with all AI on');
    } finally { t.done(); }
});

test('the switch for all AI going off is written first: when the advisor write fails, all AI is off and that change is reported', () => {
    const t = failingSetup({ own: { ...OWN_OFF, all: true, reportModels: true }, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failAiops: () => true });
    try {
        assert.throws(() => t.store.save({ all: false, incidentAdvisor: true }), (error) => {
            assert.deepEqual(error.changed, [['all', false]]);
            return true;
        });
        for (const feature of ['incidentAdvisor', 'reportModels']) assert.equal(t.store.on(feature), false, feature);
    } finally { t.done(); }
});

test('when the switch for all AI cannot be written off, the advisor switch is not written on either', () => {
    const t = failingSetup({ own: { ...OWN_OFF, all: true }, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failOwn: () => true });
    try {
        assert.throws(() => t.store.save({ all: false, incidentAdvisor: true }), (error) => {
            assert.deepEqual(error.changed, []);
            return true;
        });
        assert.equal(t.aiops().advisor.enabled, false);
        assert.equal(t.store.on('incidentAdvisor'), false);
    } finally { t.done(); }
});

test('every save that fails half way only leaves features working that worked before or that it switches on, and reports what it saved', () => {
    const keys = ['all', 'reportModels', 'incidentAdvisor'];
    const works = (s, feature) => s.all === true && s[feature] === true;
    let runs = 0;
    for (let b = 0; b < 8; b++) {
        const before = { ...ALL_OFF, all: Boolean(b & 1), reportModels: Boolean(b & 2), incidentAdvisor: Boolean(b & 4) };
        for (let r = 1; r < 27; r++) {
            // every request of one, two or three of the keys, each sent as true or false
            const request = {};
            keys.forEach((key, i) => { const pick = Math.floor(r / 3 ** i) % 3; if (pick) request[key] = pick === 2; });
            for (const failing of ['own', 'aiops']) {
                const t = failingSetup({
                    own: { ...OWN_OFF, all: before.all, reportModels: before.reportModels },
                    aiopsStart: { localAi: true, advisor: { enabled: before.incidentAdvisor, model: MODEL } },
                    failOwn: () => failing === 'own',
                    failAiops: () => failing === 'aiops'
                });
                try {
                    const next = { ...before, ...request };
                    const label = JSON.stringify({ before, request, failing });
                    let error = null;
                    try { t.store.save(request); } catch (e) { error = e; }
                    const now = t.store.saved();
                    for (const feature of ['reportModels', 'incidentAdvisor']) {
                        if (works(now, feature)) assert.ok(works(before, feature) || works(next, feature), `${feature} works without being switched on: ${label}`);
                    }
                    const really = aiSettings.KEYS.filter((key) => now[key] !== before[key]).map((key) => [key, now[key]]);
                    if (error) assert.deepEqual(error.changed, really, label);
                    else assert.deepEqual(now, next, label);
                    runs += 1;
                } finally { t.done(); }
            }
        }
    }
    assert.equal(runs, 8 * 26 * 2);
});

test('a fresh PC that cannot make its file: every feature answers off, nothing throws, one warning, and the file is made once it can be', () => {
    for (const failing of ['own', 'aiops']) {
        let broken = true;
        const t = failingSetup({ aiopsStart: { localAi: false, advisor: { enabled: true, model: MODEL } }, failOwn: () => broken && failing === 'own', failAiops: () => broken && failing === 'aiops' });
        try {
            const lines = quietErrors(() => {
                for (const feature of aiSettings.KEYS) assert.equal(t.store.on(feature), false, `${failing}: ${feature}`);
                assert.equal(t.store.ollamaInUse(), false, failing);
                assert.equal(t.store.allOn(), false, failing);
                assert.deepEqual(t.store.read(), OWN_OFF, failing);
            });
            assert.equal(lines.filter((line) => line.includes('ai-settings.json')).length, 1, `${failing}: one warning, not one per pledge`);
            assert.equal(t.ownText(), null, `${failing}: no file yet`);
            broken = false;
            assert.deepEqual(t.store.saved(), ALL_OFF, failing);
            assert.deepEqual(JSON.parse(t.ownText()), OWN_OFF, failing);
            assert.equal(t.aiops().advisor.enabled, false, failing);
            // the file goes missing again later and cannot be made: warned again, once
            broken = true;
            fs.unlinkSync(t.file);
            const again = quietErrors(() => {
                assert.equal(t.store.on('pledgeCheck'), false, failing);
                assert.equal(t.store.on('translate'), false, failing);
            });
            assert.equal(again.filter((line) => line.includes('ai-settings.json')).length, 1, `${failing}: warned again after the file was made once`);
        } finally { t.done(); }
    }
});

test('a save is refused while a fresh PC cannot make its file, so an advisor left on from before never starts working with all AI', () => {
    for (const failing of ['own', 'aiops']) {
        const t = failingSetup({ aiopsStart: { localAi: true, advisor: { enabled: true, model: MODEL } }, failOwn: () => failing === 'own', failAiops: () => failing === 'aiops' });
        try {
            quietErrors(() => {
                assert.throws(() => t.store.save({ all: true }), Error, failing);
                assert.equal(t.store.allOn(), false, failing);
                assert.equal(t.store.on('incidentAdvisor'), false, failing);
            });
            assert.equal(t.ownText(), null, failing);
        } finally { t.done(); }
    }
});

test('a fresh PC whose first set up fails once and works a moment later never brings back an advisor left on from before', () => {
    let writes = 0;
    const t = failingSetup({ aiopsStart: { localAi: true, advisor: { enabled: true, model: MODEL } }, failAiops: () => { writes += 1; return writes === 1; } });
    try {
        quietErrors(() => {
            try { t.store.save({ all: true }); } catch { /* refused: the file could not be made yet */ }
        });
        assert.equal(t.store.on('incidentAdvisor'), false, 'it was never switched on on this page');
        const result = t.store.save({ all: true });
        assert.deepEqual(result.changed, [['all', true]]);
        assert.equal(t.store.on('incidentAdvisor'), false);
        assert.equal(t.store.on('reportModels'), false);
    } finally { t.done(); }
});

test('the setup warning comes back after another server made the file and it went missing again', () => {
    const t = failingSetup({ aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failOwn: () => true });
    try {
        const lines = quietErrors(() => {
            assert.equal(t.store.on('translate'), false);
            // the kiosk server made the file (same folder, its own store)
            fs.writeFileSync(t.file, JSON.stringify(OWN_OFF));
            assert.equal(t.store.on('translate'), false);
            fs.unlinkSync(t.file);
            assert.equal(t.store.on('translate'), false);
            assert.equal(t.store.on('translate'), false);
        });
        assert.equal(lines.filter((line) => line.includes('ai-settings.json')).length, 2, 'once before the file was made, once after it went missing again');
    } finally { t.done(); }
});

test('a save that does not change the advisor never writes the incident settings, so a broken incident settings file cannot block it', () => {
    for (const changes of [{ translate: true }, { all: true }, { all: false }, { reportModels: false }]) {
        let aiopsWrites = 0;
        const t = failingSetup({ own: { ...OWN_OFF, all: true }, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failAiops: () => { aiopsWrites += 1; return true; } });
        try {
            const result = t.store.save(changes);
            const [[name, value]] = Object.entries(changes);
            assert.equal(result.settings[name], value, JSON.stringify(changes));
            assert.equal(aiopsWrites, 0, JSON.stringify(changes));
        } finally { t.done(); }
    }
});

// The AI Settings page script in a sandbox. The fake fetch answers the save (PUT) with put and the read again (GET)
// with get; an Error is thrown like a lost connection.
function pageSetup({ put, get }) {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/aiSettings.js'), 'utf8');
    const status = { textContent: '', error: false, classList: { toggle: (name, on) => { if (name === 'is-error') status.error = Boolean(on); } } };
    const calls = [];
    const page = vm.createContext({
        console,
        document: { getElementById: (id) => (id === 'ai-settings-status' ? status : null), addEventListener: () => {} },
        sessionStorage: { getItem: () => 'system_admin' },
        uiPill: () => '',
        escapeHtmlSafe: (text) => String(text),
        fetch: async (url, options = {}) => {
            const method = options.method || 'GET';
            calls.push(method);
            const answer = method === 'PUT' ? put : get;
            if (answer instanceof Error) throw answer;
            return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
        }
    });
    vm.runInContext(`${source}\nthis.saveAiSetting = saveAiSetting;\nthis.state = () => ({ data: aiSettingsData, ai: adminAiState });\nthis.setData = (data) => { aiSettingsData = data; };`, page, { filename: 'aiSettings.js' });
    return { page, status, calls };
}
const EFFECTIVE_OFF = { reportModels: false, pledgeCheck: false, translate: false, incidentAdvisor: false };
const pageAnswer = (settings, effective = EFFECTIVE_OFF) => ({ success: true, settings, effective, pledge: {} });

test('the AI Settings page reads the settings again when the answer of a save that worked was lost', async () => {
    const now = pageAnswer({ ...ALL_OFF, all: true });
    const t = pageSetup({ put: new TypeError('Failed to fetch'), get: { status: 200, body: now } });
    t.page.setData(pageAnswer(ALL_OFF));
    await t.page.saveAiSetting('all', true);
    assert.deepEqual(t.calls, ['PUT', 'GET']);
    assert.equal(t.page.state().data, now, 'the switches show what the server has saved');
    assert.deepEqual(t.page.state().ai, EFFECTIVE_OFF);
    assert.equal(t.status.textContent, 'Saved: All AI features is on. The page checked the server again because its first answer failed.');
    assert.equal(t.status.error, false);
});

test('after a save that failed half way the page shows what is saved now and says it was not saved', async () => {
    const now = pageAnswer({ ...ALL_OFF, incidentAdvisor: false });
    const t = pageSetup({ put: { status: 500, body: { success: false, error: 'Only part of the change was saved.' } }, get: { status: 200, body: now } });
    t.page.setData(pageAnswer({ ...ALL_OFF, all: true }));
    await t.page.saveAiSetting('incidentAdvisor', true);
    assert.deepEqual(t.calls, ['PUT', 'GET']);
    assert.equal(t.page.state().data, now);
    assert.equal(t.status.textContent, 'Not saved: Only part of the change was saved. The switches show what is saved now.');
    assert.equal(t.status.error, true);
});

test('when the page cannot read the settings again after a failed save, it keeps the old switches and says to open the page again', async () => {
    for (const get of [new TypeError('Failed to fetch'), { status: 401, body: { success: false, error: 'Not signed in' } }, { status: 500, body: { success: false } }]) {
        const old = pageAnswer(ALL_OFF);
        const t = pageSetup({ put: new TypeError('Failed to fetch'), get });
        t.page.setData(old);
        await t.page.saveAiSetting('all', true);
        assert.deepEqual(t.calls, ['PUT', 'GET']);
        assert.equal(t.page.state().data, old, JSON.stringify(get));
        assert.equal(t.status.textContent, 'Not saved: Failed to fetch. The page could not check what is saved now, so open this page again before changing a switch.');
        assert.equal(t.status.error, true);
    }
});

test('a save that worked is shown straight from its answer, without a second read', async () => {
    const answer = { ...pageAnswer({ ...ALL_OFF, all: true }), changed: ['all'] };
    const t = pageSetup({ put: { status: 200, body: answer }, get: new Error('not asked') });
    t.page.setData(pageAnswer(ALL_OFF));
    await t.page.saveAiSetting('all', true);
    assert.deepEqual(t.calls, ['PUT']);
    assert.equal(t.page.state().data, answer);
    assert.equal(t.status.textContent, 'Saved: All AI features is on.');
});

test('the save route writes what a half failed save changed to the audit log and answers with what is saved now', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../backend/features/admin/routes.js'), 'utf8');
    const start = src.indexOf("router.put('/ai-settings'");
    assert.ok(start > 0, 'route found');
    const route = src.slice(start, src.indexOf('\n});', start));
    const failure = route.slice(route.indexOf('} catch (error) {'));
    assert.match(failure, /error\.changed/);
    assert.match(failure, /logAudit\(value \? 'AI_SETTING_ON' : 'AI_SETTING_OFF'/);
    assert.match(failure, /status\(500\)/);
    assert.match(failure, /aiSettings\.status\(\)/);
});

// <Jun Kai end>
