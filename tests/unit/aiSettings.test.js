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
const { saveRoute } = require('../../backend/features/aiSettings/saveRoute');
const { writeJsonAtomic } = require('../../backend/core/jsonFile');

// the detection settings file is fine
const FINE = { note: () => ({ problem: null, held: false, builtIn: false }), partProblem: () => null };
// a store on a temp file, with incident settings kept in memory
function setup(aiopsStart = { localAi: true, advisor: { enabled: true, model: 'qwen2.5:3b' } }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-settings-'));
    const file = path.join(dir, 'ai-settings.json');
    let aiops = JSON.parse(JSON.stringify(aiopsStart));
    const fake = { ...FINE, read: () => aiops, write: (next) => { aiops = JSON.parse(JSON.stringify(next)); } };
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

// A store whose writes can be made to fail: failOwn() for ai-settings.json, failAiops() for the incident settings, and
// failHold() for ai-settings-off.json, the small file that holds AI off. failRemove() makes the removal of that one fail.
// failRead() makes every read of the incident settings fail, afterOwn(file) runs after each write of ai-settings.json,
// and clock.now is the time the store sees. other() is a second store on the same files: the kiosk server, or this one
// after a restart.
function failingSetup({ own = null, aiopsStart, failOwn = () => false, failAiops = () => false, failHold = () => false, failRemove = () => false, failRead = () => false, afterOwn = () => {}, file: other = null, detection = FINE }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-settings-fail-'));
    const file = other ? other(dir) : path.join(dir, 'ai-settings.json');
    if (own) fs.writeFileSync(file, JSON.stringify(own));
    let aiops = JSON.parse(JSON.stringify(aiopsStart));
    const clock = { now: 1e12 };
    const count = { reads: 0 };
    const fake = {
        ...detection,
        read: () => {
            count.reads += 1;
            if (failRead()) throw new Error('the incident settings could not be read (test)');
            return JSON.parse(JSON.stringify(aiops));
        },
        write: (next) => {
            if (failAiops()) throw new Error('the incident settings could not be written (test)');
            aiops = JSON.parse(JSON.stringify(next));
        }
    };
    const holdFile = path.join(dir, 'ai-settings-off.json');
    const writeJson = (target, value, options) => {
        if (target === holdFile) {
            count.holdOptions = options;
            if (failHold()) throw new Error('the small file could not be written (test)');
            return fs.writeFileSync(target, JSON.stringify(value));
        }
        if (failOwn()) throw new Error('ai-settings.json could not be written (test)');
        fs.writeFileSync(target, JSON.stringify(value));
        afterOwn(target);
    };
    const removeFile = (target) => {
        if (failRemove()) throw new Error('the small file could not be removed (test)');
        fs.unlinkSync(target);
    };
    const ownText = () => {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') return null;
            throw error;
        }
    };
    const make = () => aiSettings.createStore({ file: () => file, aiops: fake, writeJson, removeFile, now: () => clock.now });
    return { store: make(), other: make, file, holdFile, ownText, clock, count, aiops: () => aiops, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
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
            return true;
        });
        assert.equal(t.ownText(), before, 'the switch for all AI was never written');
        assert.equal(t.store.allOn(), false);
        assert.equal(t.store.on('incidentAdvisor'), false);
    } finally { t.done(); }
});

test('the switch for all AI going on is written last: when that write fails, all AI stays off and the advisor switch saved before it is taken back', () => {
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failOwn: () => true });
    try {
        assert.throws(() => t.store.save({ all: true, incidentAdvisor: true }), (error) => {
            assert.deepEqual(error.changed, []);
            return true;
        });
        assert.deepEqual(t.store.saved(), ALL_OFF);
        assert.equal(t.aiops().advisor.enabled, false);
        assert.equal(t.store.allOn(), false);
        assert.equal(t.store.on('incidentAdvisor'), false);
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

test('when the switch for all AI cannot be written off, AI is off all the same and the advisor switch is not written on', () => {
    const t = failingSetup({ own: { ...OWN_OFF, all: true }, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failOwn: () => true });
    try {
        const lines = quietErrors(() => assert.throws(() => t.store.save({ all: false, incidentAdvisor: true }), (error) => {
            assert.deepEqual(error.changed, [['all', false]]);
            return true;
        }));
        assert.equal(lines.length, 1);
        assert.equal(t.aiops().advisor.enabled, false);
        assert.equal(t.store.allOn(), false);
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

test('a fresh PC that cannot make its file: every feature answers off, nothing throws, one warning, one try a minute, and the file is made once it can be', () => {
    for (const failing of ['own', 'aiops']) {
        let broken = true;
        let tries = 0;
        const fails = (which) => () => { if (which === 'aiops') tries += 1; return broken && failing === which; };
        const t = failingSetup({ aiopsStart: { localAi: false, advisor: { enabled: true, model: MODEL } }, failOwn: fails('own'), failAiops: fails('aiops') });
        try {
            const lines = quietErrors(() => {
                for (const feature of aiSettings.KEYS) assert.equal(t.store.on(feature), false, `${failing}: ${feature}`);
                assert.equal(t.store.ollamaInUse(), false, failing);
                assert.equal(t.store.allOn(), false, failing);
                assert.deepEqual(t.store.read(), OWN_OFF, failing);
                assert.equal(tries, 1, `${failing}: one try, not one per question (each try can hold the server up)`);
                t.clock.now += 59999;
                t.store.read();
                assert.equal(tries, 1, `${failing}: not yet a minute`);
                t.clock.now += 1;
                t.store.read();
                assert.equal(tries, 2, `${failing}: tried again after a minute`);
                t.clock.now -= 3600000;
                t.store.read();
                assert.equal(tries, 3, `${failing}: a clock set back an hour does not stop the tries`);
            });
            assert.equal(lines.filter((line) => line.includes('ai-settings.json')).length, 1, `${failing}: one warning, not one per pledge`);
            assert.equal(t.ownText(), null, `${failing}: no file yet`);
            broken = false;
            t.clock.now += 60000;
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

test('a new PC with neither file and a folder that cannot be written: nothing throws, every feature is off, the page gets an answer and a save is refused', () => {
    const t = failingSetup({ aiopsStart: { advisor: { enabled: true, model: MODEL } }, failRead: () => true, failOwn: () => true, failAiops: () => true });
    try {
        const lines = quietErrors(() => {
            for (const feature of aiSettings.KEYS) assert.equal(t.store.on(feature), false, feature);
            const status = t.store.status();
            assert.deepEqual(status.settings, ALL_OFF);
            assert.deepEqual(status.effective, { reportModels: false, pledgeCheck: false, translate: false, incidentAdvisor: false });
            assert.throws(() => t.store.save({ all: true }), (error) => { assert.deepEqual(error.changed || [], []); return true; });
        });
        assert.equal(lines.filter((line) => line.includes('ai-settings.json')).length, 1);
        assert.equal(t.ownText(), null);
    } finally { t.done(); }
});

test('the incident settings that cannot be read count as an advisor that is off, and the other features keep working', () => {
    const t = failingSetup({ own: { ...OWN_OFF, all: true, reportModels: true }, aiopsStart: { advisor: { enabled: true, model: MODEL } }, failRead: () => true });
    try {
        assert.equal(t.store.on('incidentAdvisor'), false);
        assert.equal(t.store.on('reportModels'), true);
        assert.equal(t.store.saved().incidentAdvisor, false);
        const before = t.ownText();
        assert.throws(() => t.store.save({ reportModels: false }), /could not be read/, 'nothing is saved over a switch nobody can see');
        assert.equal(t.ownText(), before);
    } finally { t.done(); }
});

test('a feature that is off, or switched off with all AI, is answered without reading the incident settings', () => {
    const t = failingSetup({ own: { ...OWN_OFF, reportModels: true }, aiopsStart: { advisor: { enabled: true, model: MODEL } } });
    try {
        for (const feature of aiSettings.KEYS) assert.equal(t.store.on(feature), false, feature);
        assert.equal(t.count.reads, 0);
    } finally { t.done(); }
});

test('an AI settings file that cannot be opened counts as all off, says so once, and a save never writes over it', () => {
    // a folder with the file's name: opening it fails, but not because it is missing
    const t = failingSetup({ file: (dir) => { const at = path.join(dir, 'ai-settings.json'); fs.mkdirSync(at); return at; }, aiopsStart: { advisor: { enabled: true, model: MODEL } } });
    try {
        const lines = quietErrors(() => {
            for (const feature of aiSettings.KEYS) assert.equal(t.store.on(feature), false, feature);
            assert.equal(t.store.allOn(), false);
            assert.equal(t.store.status().unreadable, true);
            assert.throws(() => t.store.save({ all: true }), /could not be opened/);
        });
        assert.equal(lines.length, 1);
        assert.match(lines[0], /Could not open ai-settings\.json/);
        assert.equal(t.aiops().advisor.enabled, true, 'the incident settings are not touched');
    } finally { t.done(); }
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

test('a request that is wrong is refused before a fresh PC gets its files', () => {
    for (const body of [{ nope: true }, { all: 'yes' }, null, [true], 'all']) {
        const t = failingSetup({ aiopsStart: { localAi: false, advisor: { enabled: true, model: MODEL } }, failOwn: () => true, failAiops: () => true });
        try {
            assert.ok(t.store.save(body).error, JSON.stringify(body));
            assert.equal(t.ownText(), null, JSON.stringify(body));
            assert.deepEqual(t.aiops(), { localAi: false, advisor: { enabled: true, model: MODEL } }, JSON.stringify(body));
        } finally { t.done(); }
    }
});

test('the first set up of a PC switches an old advisor off, and that is never reported as a change the admin asked for', () => {
    const start = { localAi: true, advisor: { enabled: true, model: MODEL } };
    const works = failingSetup({ aiopsStart: start });
    try {
        assert.deepEqual(works.store.save({ all: true }).changed, [['all', true]]);
        assert.equal(works.store.on('incidentAdvisor'), false);
    } finally { works.done(); }
    const fails = failingSetup({ aiopsStart: start, failOwn: () => true });
    try {
        assert.throws(() => fails.store.save({ all: true }), (error) => {
            assert.equal(error.changed, undefined);
            return true;
        });
        assert.equal(fails.aiops().advisor.enabled, false);
    } finally { fails.done(); }
});

test('a save that another server replaced in the same moment is not reported as changed', () => {
    // the kiosk server makes the missing file (everything off) right after the admin's first save
    let armed = false;
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, afterOwn: (file) => { if (armed) fs.writeFileSync(file, JSON.stringify(OWN_OFF)); } });
    try {
        armed = true;
        const result = t.store.save({ all: true, translate: true });
        assert.deepEqual(result.changed, []);
        assert.deepEqual(result.settings, ALL_OFF);
    } finally { t.done(); }
});

test('a switch the request did not name is never reported, even when it changed in the same moment', () => {
    let aiopsNow = null;
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, afterOwn: () => { aiopsNow().advisor.enabled = true; } });
    aiopsNow = t.aiops;
    try {
        const result = t.store.save({ translate: true });
        assert.deepEqual(result.changed, [['translate', true]]);
        assert.equal(result.settings.incidentAdvisor, true, 'the answer still shows what is saved');
    } finally { t.done(); }
});

test('a save whose files cannot be read back reports what it wrote', () => {
    let gone = false;
    const t = failingSetup({
        own: OWN_OFF,
        aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } },
        failRead: () => gone,
        afterOwn: (file) => { fs.unlinkSync(file); fs.mkdirSync(file); gone = true; }
    });
    try {
        quietErrors(() => {
            const result = t.store.save({ all: true, incidentAdvisor: true });
            assert.deepEqual(result.changed, [['all', true], ['incidentAdvisor', true]]);
        });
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
// with get; an Error is thrown like a lost connection. drawn: the page has its elements, so the switches are drawn too.
function pageSetup({ put, get, hold = null, drawn = false, role = 'system_admin' }) {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/aiSettings.js'), 'utf8');
    const status = { textContent: '', error: false, classList: { toggle: (name, on) => { if (name === 'is-error') status.error = Boolean(on); } } };
    const rows = { innerHTML: '' };
    const calls = [];
    const master = {};
    const notes = {}; // what stands in each note of a settings file, or null
    const elements = { 'ai-settings-status': status, 'ai-settings-rows': rows };
    if (drawn) Object.assign(elements, { 'ai-settings-all': master, 'ai-settings-all-state': {}, 'ai-settings-page': { classList: { toggle: () => {} } }, 'ai-settings-off-again': {}, 'ai-settings-off-btn': {} });
    const page = vm.createContext({
        console,
        document: { getElementById: (id) => elements[id] || null, addEventListener: () => {} },
        uiFileProblem: (id, text) => { notes[id] = text || null; },
        sessionStorage: { getItem: () => role },
        uiPill: () => '',
        escapeHtmlSafe: (text) => String(text),
        fetch: async (url, options = {}) => {
            const method = options.method || 'GET';
            calls.push(method);
            const answer = method === 'PUT' ? put : get;
            if (method === 'GET' && hold) await hold;
            if (answer instanceof Error) throw answer;
            return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
        }
    });
    vm.runInContext(`${source}\nthis.saveAiSetting = saveAiSetting;\nthis.state = () => ({ data: aiSettingsData, ai: adminAiState, busy: aiSettingsBusy });\nthis.refresh = refreshAdminAiState;\nthis.load = loadAiSettingsPage;\nthis.setData = (data) => { aiSettingsData = data; };`, page, { filename: 'aiSettings.js' });
    return { page, status, rows, calls, master, notes, elements };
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
    assert.equal(t.status.textContent, 'All AI features are on now. The first answer of the server failed, so the page checked again.');
    assert.equal(t.status.error, false);
});

test('after a save that failed half way the page shows what is saved now and says it was not saved', async () => {
    const now = pageAnswer({ ...ALL_OFF, incidentAdvisor: false });
    const t = pageSetup({ put: { status: 500, body: { success: false, error: 'Could not save the AI settings.' } }, get: { status: 200, body: now } });
    t.page.setData(pageAnswer({ ...ALL_OFF, all: true }));
    await t.page.saveAiSetting('incidentAdvisor', true);
    assert.deepEqual(t.calls, ['PUT', 'GET']);
    assert.equal(t.page.state().data, now);
    assert.equal(t.status.textContent, 'Not saved. Could not save the AI settings. The switches show what is saved now.');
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
        assert.equal(t.status.textContent, 'Could not check whether this was saved. No usable answer came back from the server. Open this page again before changing a switch.');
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
    assert.equal(t.status.textContent, 'Saved: All AI features are on.');
});

test('the reason of the server is a full sentence, and the switches can be used again after every kind of answer', async () => {
    const off = pageAnswer(ALL_OFF);
    for (const [put, get, words] of [
        [{ status: 200, body: pageAnswer({ ...ALL_OFF, all: true }) }, new Error('not asked'), 'Saved: All AI features are on.'],
        [{ status: 401, body: { success: false, error: 'Not signed in' } }, { status: 200, body: off }, 'Not saved. Not signed in. The switches show what is saved now.'],
        [{ status: 503, body: {} }, { status: 200, body: off }, 'Not saved. The server answered 503. The switches show what is saved now.'],
        [new TypeError('Failed to fetch'), new TypeError('Failed to fetch'), 'Could not check whether this was saved. No usable answer came back from the server. Open this page again before changing a switch.']
    ]) {
        const t = pageSetup({ put, get });
        t.page.setData(off);
        const saving = t.page.saveAiSetting('all', true);
        assert.equal(t.page.state().busy, true, words);
        await saving;
        assert.equal(t.status.textContent, words);
        assert.equal(t.page.state().busy, false, words);
    }
});

test('a save the server answered, with a switch that is not what was asked, is not called saved and on', async () => {
    const answer = { ...pageAnswer(ALL_OFF), changed: [] };
    const t = pageSetup({ put: { status: 200, body: answer }, get: new Error('not asked') });
    t.page.setData(pageAnswer(ALL_OFF));
    await t.page.saveAiSetting('all', true);
    assert.equal(t.page.state().data, answer);
    assert.equal(t.status.textContent, 'The server saved All AI features as on, but they are off now. They may have been changed again.');
    assert.equal(t.status.error, true);
});

test('a read asked before a save was answered never puts the old switches back, whether it answers or fails', async () => {
    for (const late of [{ status: 200, body: pageAnswer(ALL_OFF, { ...EFFECTIVE_OFF, translate: true }) }, new TypeError('Failed to fetch')]) {
        for (const read of ['refresh', 'load']) {
            let release;
            const hold = new Promise((resolve) => { release = resolve; });
            const saved = pageAnswer({ ...ALL_OFF, all: true });
            const t = pageSetup({ put: { status: 200, body: saved }, get: late, hold });
            t.page.setData(pageAnswer(ALL_OFF));
            const reading = t.page[read]();
            await t.page.saveAiSetting('all', true);
            release();
            await reading;
            assert.equal(t.page.state().data, saved, read);
            assert.deepEqual(t.page.state().ai, EFFECTIVE_OFF, read);
            assert.equal(t.status.textContent, 'Saved: All AI features are on.', read);
            assert.equal(t.rows.innerHTML, '', `${read}: nothing is drawn from the old answer`);
        }
    }
});

// the save route with a store on temp files: what it answers, and the Audit Logs rows it writes
function putAiSettings(t, body, aiSettingsHere = t.store) {
    const rows = [];
    const out = { status: 200, rows };
    const res = { status: (code) => { out.status = code; return res; }, json: (answer) => { out.body = answer; return res; } };
    const logAudit = (action, who, type, id) => rows.push([action, who, type, id]);
    const lines = quietErrors(() => saveRoute({ aiSettings: aiSettingsHere, logAudit })({ body, session: { user: { username: 'tester' } } }, res));
    return { ...out, lines };
}

test('the save route answers a full save with the switches and writes one audit row per switch that changed', () => {
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: true, model: MODEL } } });
    try {
        const out = putAiSettings(t, { all: true, translate: true, reportModels: false, incidentAdvisor: false });
        assert.equal(out.status, 200);
        assert.equal(out.body.success, true);
        assert.deepEqual(out.body.changed, ['all', 'translate', 'incidentAdvisor']);
        assert.deepEqual(out.body.settings, { ...ALL_OFF, all: true, translate: true });
        assert.deepEqual(out.body.effective, { ...EFFECTIVE_OFF, translate: true });
        assert.deepEqual(out.rows, [
            ['AI_SETTING_ON', 'tester', 'ai_settings:all', null],
            ['AI_SETTING_ON', 'tester', 'ai_settings:translate', null],
            ['AI_SETTING_OFF', 'tester', 'ai_settings:incidentAdvisor', null]
        ]);
    } finally { t.done(); }
});

test('the save route answers a half save with an error and the saved switches, and writes a row for what did change', () => {
    const t = failingSetup({ own: { ...OWN_OFF, all: true, reportModels: true }, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failAiops: () => true });
    try {
        const out = putAiSettings(t, { all: false, incidentAdvisor: true });
        assert.equal(out.status, 500);
        assert.equal(out.body.success, false);
        assert.equal(out.body.error, 'Only part of the change was saved.');
        assert.deepEqual(out.body.changed, ['all']);
        assert.deepEqual(out.body.settings, { ...ALL_OFF, reportModels: true });
        assert.deepEqual(out.rows, [['AI_SETTING_OFF', 'tester', 'ai_settings:all', null]]);
        assert.equal(out.lines.length, 1, 'the server log says why');
    } finally { t.done(); }
});

test('the save route writes no audit row when nothing was saved, and no row for a request it refuses', () => {
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } }, failOwn: () => true });
    try {
        const failed = putAiSettings(t, { translate: true });
        assert.equal(failed.status, 500);
        assert.equal(failed.body.error, 'Could not save the AI settings, so nothing was changed.');
        assert.deepEqual(failed.body.changed, []);
        assert.deepEqual(failed.body.settings, ALL_OFF);
        assert.deepEqual(failed.rows, []);
        const refused = putAiSettings(t, { faceCheck: false });
        assert.equal(refused.status, 400);
        assert.equal(refused.body.field, 'faceCheck');
        assert.deepEqual(refused.rows, []);
    } finally { t.done(); }
});

test('a first save that fails after the old advisor went off is not called a part of the change', () => {
    const t = failingSetup({ aiopsStart: { localAi: true, advisor: { enabled: true, model: MODEL } }, failOwn: () => true });
    try {
        const out = putAiSettings(t, { all: true });
        assert.equal(out.status, 500);
        assert.equal(out.body.error, 'Could not save the AI settings, so nothing was changed.');
        assert.deepEqual(out.body.changed, []);
        assert.deepEqual(out.rows, []);
        assert.deepEqual(out.body.settings, ALL_OFF);
    } finally { t.done(); }
});

test('an error after the save worked is never answered as a save that failed', () => {
    const t = failingSetup({ own: OWN_OFF, aiopsStart: { localAi: true, advisor: { enabled: false, model: MODEL } } });
    try {
        assert.throws(() => putAiSettings(t, { all: true }, { ...t.store, status: () => { throw new Error('status broke (test)'); } }), /status broke/);
        assert.equal(t.store.allOn(), true, 'the switch is saved, so the page has to read it again');
    } finally { t.done(); }
});

// ---------------------------------------------------------------- how often the file is opened

const ADVISOR_OFF = { localAi: true, advisor: { enabled: false, model: MODEL } };
const TRANSLATE = { ...OWN_OFF, all: true, translate: true };
const PLEDGES = { ...OWN_OFF, all: true, pledgeCheck: true }; // as many characters as TRANSLATE

// runs fn with every reading of this file going through read(open), and tells how often it was opened
function opens(file, fn, read = (open) => open()) {
    const real = fs.readFileSync;
    let count = 0;
    fs.readFileSync = (name, ...rest) => {
        if (name !== file) return real(name, ...rest);
        count++;
        return read(() => real(name, ...rest));
    };
    try { fn(); } finally { fs.readFileSync = real; }
    return count;
}

test('the settings file is opened once as long as it stays the same, and a save of the other server is seen at once', () => {
    const t = failingSetup({ own: TRANSLATE, aiopsStart: ADVISOR_OFF });
    try {
        const ask = () => [t.store.on('translate'), t.store.on('pledgeCheck'), t.store.allOn(), t.store.unreadable(), t.store.status().effective.translate];
        assert.equal(opens(t.file, () => { for (let i = 0; i < 20; i++) assert.deepEqual(ask(), [true, false, true, false, true]); }), 1);
        // saved many times in a row, always with the same number of characters
        for (let i = 0; i < 20; i++) {
            writeJsonAtomic(t.file, i % 2 ? TRANSLATE : PLEDGES);
            assert.equal(opens(t.file, () => assert.deepEqual(ask(), i % 2 ? [true, false, true, false, true] : [false, true, true, false, false])), 1, `save ${i + 1}`);
        }
        // its own save too, and the questions after it need no reading
        t.store.save({ translate: false, reportModels: true });
        assert.equal(opens(t.file, () => assert.deepEqual([t.store.on('translate'), t.store.on('reportModels')], [false, true])), 0);
    } finally { t.done(); }
});

test('another time, another size or another file is read again, and an own save is seen even without any of them', () => {
    const t = failingSetup({ own: TRANSLATE, aiopsStart: ADVISOR_OFF });
    const look = { mtimeNs: 1n, ctimeNs: 1n, size: 1n, ino: 1n };
    const real = fs.statSync;
    fs.statSync = (name, ...rest) => (name === t.file ? { ...look } : real(name, ...rest));
    try {
        const ask = () => opens(t.file, () => assert.equal(t.store.on('translate'), true));
        assert.deepEqual([ask(), ask()], [1, 0]);
        for (const part of Object.keys(look)) {
            look[part] += 1n;
            assert.deepEqual([ask(), ask()], [1, 0], part);
        }
        t.store.save({ translate: false, reportModels: true });
        assert.deepEqual([t.store.on('translate'), t.store.on('reportModels')], [false, true]);
    } finally { fs.statSync = real; t.done(); }
});

test('a save of the other server in the moment the file is read is seen by the next question', () => {
    const t = failingSetup({ own: TRANSLATE, aiopsStart: ADVISOR_OFF });
    try {
        opens(t.file, () => t.store.allOn(), (open) => { const text = open(); writeJsonAtomic(t.file, PLEDGES); return text; });
        assert.deepEqual([t.store.on('translate'), t.store.on('pledgeCheck')], [false, true]);
    } finally { t.done(); }
});

test('a good file that turns damaged or goes missing counts as off at once, each time with one line, and works again once it is back', () => {
    const t = failingSetup({ own: TRANSLATE, aiopsStart: ADVISOR_OFF });
    const aside = `${t.file}.aside`;
    const ask = () => [t.store.allOn(), t.store.unreadable(), t.store.on('translate')];
    try {
        for (const [now, line] of [
            [() => fs.writeFileSync(t.file, '{"all":true,'), /Could not read ai-settings\.json/],
            [() => fs.writeFileSync(t.file, 'null'), /Could not read ai-settings\.json/],
            [() => fs.mkdirSync(t.file), /Could not open ai-settings\.json/]
        ]) {
            assert.deepEqual(ask(), [true, false, true]);
            fs.renameSync(t.file, aside);
            now();
            const lines = quietErrors(() => { for (let i = 0; i < 3; i++) assert.deepEqual(ask(), [false, true, false]); });
            assert.equal(lines.length, 1, lines.join('\n'));
            assert.match(lines[0], line);
            fs.rmSync(t.file, { recursive: true });
            fs.renameSync(aside, t.file); // the very same file
        }
        assert.deepEqual(ask(), [true, false, true]);
        fs.unlinkSync(t.file);
        assert.deepEqual(ask(), [false, false, false]);
        assert.deepEqual(JSON.parse(t.ownText()), OWN_OFF, 'a missing file is made with everything off');
    } finally { t.done(); }
});

test('a save opens the file itself, so it never writes over one it cannot open, and the next fault is told too', () => {
    const t = failingSetup({ own: TRANSLATE, aiopsStart: ADVISOR_OFF });
    try {
        assert.equal(t.store.on('translate'), true);
        const locked = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };
        const lines = quietErrors(() => {
            opens(t.file, () => {
                assert.throws(() => t.store.save({ incidentAdvisor: true }), /could not be opened/);
                assert.equal(t.store.on('translate'), true, 'it is still the file that was read before');
            }, locked);
            assert.deepEqual([JSON.parse(t.ownText()), t.aiops()], [TRANSLATE, ADVISOR_OFF]);
            assert.equal(t.store.on('translate'), true, 'the lock is gone');
            fs.writeFileSync(t.file, '{');
            assert.equal(t.store.on('translate'), false);
        });
        assert.deepEqual(lines.map((line) => line.match(/Could not \w+/)[0]), ['Could not read']);
    } finally { t.done(); }
});

// ---------------------------------------------------------------- "All AI off" when the settings file cannot be saved

const ALL_WORK = { all: true, reportModels: true, pledgeCheck: true, translate: true };
const ADVISOR_ON = { localAi: true, advisor: { enabled: true, model: MODEL } };
const FEATURES = aiSettings.KEYS.filter((key) => key !== 'all');
const working = (store) => FEATURES.filter((key) => store.on(key));
// a stand in for a program that does not let the settings file be opened
const busy = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };

test('all AI off with a settings file that cannot be written: a small file holds it off in both servers and after a restart, until a save works', () => {
    let full = true;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => full });
    try {
        const kiosk = t.other(); // the kiosk server: it has read the switches before
        assert.deepEqual(working(kiosk), FEATURES);
        let result;
        const lines = quietErrors(() => { result = t.store.save({ all: false }); });
        assert.deepEqual([result.changed, result.held, result.settings.all], [[['all', false]], 'file', false]);
        assert.equal(lines.length, 1);
        assert.match(lines[0], /Could not save "All AI off" in ai-settings\.json \(.*\), so a small file next to it holds every AI feature off/);
        assert.deepEqual(JSON.parse(t.ownText()), ALL_WORK, 'the settings file still says on');
        assert.deepEqual(JSON.parse(fs.readFileSync(t.holdFile, 'utf8')).off, ['all']);
        for (const store of [t.store, kiosk, t.other()]) {
            assert.deepEqual(working(store), []);
            assert.deepEqual([store.allOn(), store.ollamaInUse(), store.saved().all, store.read().all], [false, false, false, false]);
            const { held } = store.status();
            assert.deepEqual([held.by, held.switches], ['file', ['all']]);
            assert.match(held.text, /^Every AI feature is off, and stays off after a restart\. .*could not be saved, so a second small file/);
        }
        // the file can be written again: any save puts "off" into it and lets go of the small file
        full = false;
        assert.deepEqual(t.store.save({ translate: false }).changed, [['translate', false]]);
        assert.deepEqual(JSON.parse(t.ownText()), { ...ALL_WORK, all: false, translate: false });
        assert.equal(fs.existsSync(t.holdFile), false);
        assert.equal(t.store.status().held, undefined);
        assert.deepEqual(working(kiosk), []);
        // and switched on it works again, everywhere
        assert.deepEqual(t.store.save({ all: true }).changed, [['all', true]]);
        assert.deepEqual([working(t.store), working(kiosk)], [['reportModels', 'pledgeCheck', 'incidentAdvisor'], ['reportModels', 'pledgeCheck', 'incidentAdvisor']]);
    } finally { t.done(); }
});

test('all AI off with no file that can be written: this server holds it off, says that the kiosk server and a restart do not, and tries again once a minute', () => {
    let tries = 0;
    let full = true;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => full, failHold: () => { tries += 1; return full; } });
    try {
        const kiosk = t.other();
        let result;
        const lines = quietErrors(() => { result = t.store.save({ all: false }); });
        assert.deepEqual([result.changed, result.held], [[['all', false]], 'memory']);
        assert.match(lines[0], /so this server holds every AI feature off in its memory$/);
        assert.deepEqual([working(t.store), t.store.allOn()], [[], false]);
        assert.deepEqual(working(kiosk), FEATURES, 'nothing tells the other server, and the page says so');
        const { held } = t.store.status();
        assert.equal(held.by, 'memory');
        assert.match(held.text, /could not be saved\. If the server restarts now, the switches saved before count again, and AI can be on\./);
        assert.match(held.text, /kiosk server \(port 3003\) follows the saved switches too, so its pledge check may still use AI\./);
        assert.equal(tries, 1, 'one try, not one per question');
        t.clock.now += 59999;
        assert.equal(t.store.allOn(), false);
        assert.equal(tries, 1, 'not yet a minute');
        t.clock.now += 1;
        assert.equal(t.store.allOn(), false);
        assert.equal(tries, 2);
        t.clock.now -= 3600000;
        assert.equal(t.store.allOn(), false);
        assert.equal(tries, 3, 'a clock set back an hour does not stop the tries');
        full = false;
        t.clock.now += 60000;
        assert.equal(t.store.status().held.by, 'file', 'saved now, in the small file');
        assert.deepEqual([working(t.store), working(kiosk), working(t.other())], [[], [], []]);
        t.clock.now += 60000;
        assert.equal(t.store.allOn(), false);
        assert.equal(tries, 4, 'no try once it is saved');
    } finally { t.done(); }
});

test('all AI off held in memory ends with a save that works, and not with one that fails', () => {
    let full = true;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => full, failHold: () => full });
    try {
        quietErrors(() => {
            t.store.save({ all: false });
            assert.throws(() => t.store.save({ all: true }), (error) => { assert.deepEqual(error.changed, []); return true; });
        });
        assert.deepEqual(working(t.store), []);
        full = false;
        assert.deepEqual(t.store.save({ all: true }).changed, [['all', true]], 'an admin switched it on again');
        assert.deepEqual([working(t.store), t.store.status().held], [FEATURES, undefined]);
    } finally { t.done(); }
});

test('all AI off holds when the settings file cannot be opened, when a new PC cannot make it, and when the incident settings cannot be read', () => {
    const locked = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
    try {
        assert.deepEqual(working(locked.store), FEATURES);
        quietErrors(() => opens(locked.file, () => {
            assert.equal(locked.store.save({ all: false }).held, 'file');
            assert.deepEqual([locked.store.status().held.by, locked.store.status().unreadable], ['file', undefined], 'the switches are known');
            assert.deepEqual([locked.other().status().held.by, locked.other().status().unreadable], ['file', true], 'told while the file cannot be read too');
        }, busy));
        assert.deepEqual(JSON.parse(locked.ownText()), ALL_WORK, 'nothing is written over it');
        assert.deepEqual([working(locked.store), working(locked.other())], [[], []], 'AI does not come back when the other program lets go of the file');
    } finally { locked.done(); }

    const fresh = failingSetup({ aiopsStart: ADVISOR_ON, failOwn: () => true });
    try {
        quietErrors(() => assert.equal(fresh.store.save({ all: false }).held, 'file'));
        fs.writeFileSync(fresh.file, JSON.stringify(ALL_WORK)); // the old settings come back, from a backup for example
        assert.deepEqual([working(fresh.store), working(fresh.other())], [[], []]);
    } finally { fresh.done(); }

    const blind = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failRead: () => true, failAiops: () => true });
    try {
        const result = blind.store.save({ all: false });
        assert.deepEqual([result.changed, result.held], [[['all', false]], null]);
        assert.equal(JSON.parse(blind.ownText()).all, false, 'saved in the settings file: this switch does not need the incident settings');
    } finally { blind.done(); }
});

test('a small file that is damaged, empty or no file at all holds every AI feature off', () => {
    for (const [name, make] of [
        ['cut off', (file) => fs.writeFileSync(file, '{"off":["al')],
        ['empty', (file) => fs.writeFileSync(file, '')],
        ['null', (file) => fs.writeFileSync(file, 'null')],
        ['no switches', (file) => fs.writeFileSync(file, '{"off":[]}')],
        ['a switch nobody knows', (file) => fs.writeFileSync(file, '{"off":["reportModels","faceCheck"]}')],
        ['a word in place of the list', (file) => fs.writeFileSync(file, '{"off":"reportModels"}')],
        ['a folder', (file) => fs.mkdirSync(file)]
    ]) {
        const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
        try {
            make(t.holdFile);
            assert.deepEqual([working(t.store), t.store.allOn(), t.store.status().held.switches], [[], false, ['all']], name);
            assert.deepEqual(JSON.parse(t.ownText()), ALL_WORK, `${name}: a read changes nothing`);
            if (name === 'a folder') continue;
            assert.deepEqual(t.store.save({ all: true }).changed, [['all', true]], name);
            assert.deepEqual(working(t.store), FEATURES, `${name}: switched on by an admin`);
        } finally { t.done(); }
    }
});

test('the note about a small file that cannot be read names that file and promises nothing, and all AI can be switched off for good', () => {
    const UNSURE = 'Every AI feature counts as off now, because the small file that can hold AI off, backend\\data\\ai-settings-off.json, cannot be read. AI can be on again as soon as it can. Ask the person who looks after this PC to look at that file.';
    for (const [name, content, read] of [['locked', '{"off":["translate"]}', busy], ['empty', '', undefined], ['cut off', '{"off":["al', undefined]]) {
        const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
        try {
            fs.writeFileSync(t.holdFile, content);
            opens(t.holdFile, () => {
                const { held, offAgain, fileNote } = t.store.status();
                assert.deepEqual([held, offAgain, fileNote], [{ by: 'unsure', switches: ['all'], text: UNSURE }, true, undefined], name);
                assert.equal(t.store.save({ all: false }).held, null);
                assert.deepEqual([t.store.status().held, t.store.status().offAgain], [undefined, undefined], `${name}: the settings file says off now`);
            }, read);
            assert.deepEqual([working(t.store), working(t.other())], [[], []], name);
        } finally { t.done(); }
    }
    // what only this server holds off is told next to it
    const both = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => true });
    try {
        fs.writeFileSync(both.holdFile, '{"off":["translate"]}');
        quietErrors(() => opens(both.holdFile, () => {
            assert.equal(both.store.save({ all: false }).held, 'memory');
            const { by, text } = both.store.status().held;
            assert.equal(by, 'memory');
            assert.match(text, /^Every AI feature is off in this server, but that could not be saved\. If the server restarts now/);
        }, busy));
    } finally { both.done(); }
});

test('the note about a missing settings file says what is in the way: the disk, or the detection settings file', () => {
    const START = 'Every AI feature is off, and stays off after a restart: there is no AI settings file on the server, and AI only works when that file says so.';
    const DETECT = ' It can only be made once the detection settings file (aiops-settings.json) can be saved.';
    const refused = Object.assign(new Error('refused (test)'), { forStaff: 'It is set to read only.' });
    const fine = FINE.note();
    for (const [name, options, words] of [
        ['the disk', { failOwn: () => true }, ' It could not be made. Ask the person who looks after this PC to check the free space on the disk and the folder backend\\data.'],
        ['read only', { failAiops: () => { throw refused; } }, `${DETECT} It is set to read only.`],
        ['damaged, and the other note says so', { failAiops: () => { throw refused; }, detection: { note: () => ({ ...fine, problem: 'It is damaged.', builtIn: true }), partProblem: () => 'It is damaged.' } }, DETECT]
    ]) {
        for (const failHold of [false, true]) {
            const t = failingSetup({ aiopsStart: ADVISOR_ON, ...options, failHold: () => failHold });
            try {
                quietErrors(() => {
                    assert.equal(t.store.save({ all: false }).held, failHold ? 'memory' : 'file', name);
                    assert.equal(t.store.status().held.text, START + words, name);
                    assert.deepEqual([t.store.status().offAgain, working(t.store), working(t.other())], [undefined, [], []], `${name}: it is off in both servers`);
                });
            } finally { t.done(); }
        }
    }
    // what stood in the way before is not told any more, and a save tells the reason as well
    let why = refused;
    const later = failingSetup({ aiopsStart: ADVISOR_ON, failOwn: () => true, failAiops: () => { if (why) throw why; } });
    const saves = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failAiops: () => { throw refused; } });
    try {
        quietErrors(() => later.store.save({ all: false }));
        why = null;
        quietErrors(() => later.store.save({ all: false }));
        assert.match(later.store.status().held.text, /It could not be made\. .* the free space/);
        assert.equal(putAiSettings(saves, { incidentAdvisor: false }).body.error, 'Could not save the AI settings, so nothing was changed. It is set to read only.');
    } finally { later.done(); saves.done(); }
});

test('the page is told when AI only counts as off, and why the switches cannot be read', () => {
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
    const told = (store = t.store) => { const { offAgain, fileNote } = store.status(); return [offAgain, fileNote]; };
    try {
        assert.deepEqual(told(), [undefined, undefined], 'AI is on');
        quietErrors(() => opens(t.file, () => {
            const [again, note] = told(t.other());
            assert.equal(again, true);
            assert.match(note, /cannot be opened right now, so this page cannot show the saved switches\. Nothing in it was changed\..*The kiosk server \(port 3003\) may go by them already/);
        }, busy));
        fs.writeFileSync(t.file, '{"all":tr');
        quietErrors(() => {
            const [again, note] = told();
            assert.equal(again, true);
            assert.match(note, /could not be read: it is cut off or damaged\. .* The next switch that is saved here makes a new file\.$/);
            t.store.save({ all: false });
        });
        assert.deepEqual([told(), JSON.parse(t.ownText())], [[undefined, undefined], OWN_OFF], 'off is saved in a new file');
    } finally { t.done(); }
});

test('the page is told what is wrong with the file of the advisor switch, and whether it can be changed', () => {
    const said = (note, part) => {
        const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, detection: { note: () => ({ problem: null, held: false, builtIn: false, ...note }), partProblem: () => part } });
        try { return t.store.status().problem; } finally { t.done(); }
    };
    const IN = 'The switch of the Incident advisor is in that file';
    assert.equal(said({}, null), undefined);
    assert.equal(said({ problem: 'It is damaged.' }, null), `It is damaged. ${IN}.`, 'a server that knows the saved settings can save them');
    assert.equal(said({ problem: 'It is held.', held: true }, null), `It is held. ${IN}, so it cannot be changed here until the file can be used.`);
    assert.equal(said({ problem: 'One value is wrong.' }, 'One value is wrong.'), `One value is wrong. ${IN}, so it cannot be changed here until the file can be used.`);
    assert.equal(said({ problem: 'It is damaged.', builtIn: true }, 'It is damaged.'), `It is damaged. ${IN}, so it shows off and cannot be changed here until the file can be used.`);
});

test('with a detection settings file that is damaged and not held, all AI can be switched on, and the advisor stays off', () => {
    const t = failingSetup({ own: { ...ALL_WORK, all: false }, aiopsStart: ADVISOR_OFF, detection: { note: () => ({ problem: 'It is damaged.', held: false, builtIn: true }), partProblem: () => 'It is damaged.' } });
    try {
        for (const value of [true, false]) assert.throws(() => t.store.save({ incidentAdvisor: value }), (error) => error.say === 'It is damaged.' && error.changed === undefined);
        assert.deepEqual([t.store.save({ all: true }).changed, working(t.store)], [[['all', true]], ['reportModels', 'pledgeCheck', 'translate']]);
    } finally { t.done(); }
});

test('AI is not switched on while the small file that holds it off cannot be removed, and nothing is changed then', () => {
    let stuck = true;
    const t = failingSetup({ own: { ...ALL_WORK, translate: false }, aiopsStart: ADVISOR_OFF, failRemove: () => stuck });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['all'] }));
        const before = t.store.saved();
        assert.throws(() => t.store.save({ all: true, translate: true, incidentAdvisor: true }), (error) => {
            assert.match(error.message, /could not be removed/);
            assert.deepEqual(error.changed, []);
            return true;
        });
        assert.deepEqual([t.store.saved(), working(t.store), working(t.other())], [before, [], []]);
        assert.equal(t.aiops().advisor.enabled, false);
        // a save that switches nothing held on does not need it gone: the settings file says off by now
        assert.deepEqual(t.store.save({ translate: true }).changed, [['translate', true]]);
        assert.deepEqual([JSON.parse(t.ownText()).all, t.store.status().held, fs.existsSync(t.holdFile)], [false, undefined, true]);
        stuck = false;
        t.store.save({ all: true });
        assert.deepEqual(working(t.store), ['reportModels', 'pledgeCheck', 'translate']);
    } finally { t.done(); }
});

test('a small file that holds two switches off and cannot be removed stops a save that switches only one of them on', () => {
    const t = failingSetup({ own: { ...ALL_WORK, all: false }, aiopsStart: ADVISOR_OFF, failRemove: () => true });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['all', 'translate'] }));
        assert.throws(() => t.store.save({ all: true }), /could not be removed/);
        assert.deepEqual([JSON.parse(t.ownText()).all, working(t.store)], [false, []]);
    } finally { t.done(); }
});

test('a small file that is still there after its removal seemed to work stops the save too', () => {
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
    const real = fs.unlinkSync;
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['all'] }));
        fs.unlinkSync = () => {}; // Windows takes a file away only when the last program lets go of it
        assert.throws(() => t.store.save({ all: true }), (error) => { assert.match(error.message, /still there/); assert.deepEqual(error.changed, []); return true; });
        assert.deepEqual(working(t.store), []);
    } finally { fs.unlinkSync = real; t.done(); }
});

test('a feature that is held off stays held when "All AI off" has to be held too, and is not switched on with all AI', () => {
    let full = true;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_OFF, failOwn: () => full });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['reportModels'] }));
        assert.deepEqual(working(t.store), ['pledgeCheck', 'translate']);
        quietErrors(() => t.store.save({ all: false }));
        assert.deepEqual(JSON.parse(fs.readFileSync(t.holdFile, 'utf8')).off, ['reportModels', 'all']);
        full = false;
        t.store.save({ all: true });
        assert.deepEqual([working(t.store), working(t.other())], [['pledgeCheck', 'translate'], ['pledgeCheck', 'translate']]);
    } finally { t.done(); }
});

test('"All AI off" still holds after a small file that another program had locked can be read again', () => {
    // it lists one feature only, and while it is locked nobody can know that
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => true });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['reportModels'] }));
        quietErrors(() => opens(t.holdFile, () => {
            assert.equal(t.store.save({ all: false }).held, 'memory');
            assert.deepEqual([working(t.store), t.store.status().held.by], [[], 'memory']);
        }, busy));
        assert.deepEqual(JSON.parse(fs.readFileSync(t.holdFile, 'utf8')).off, ['reportModels'], 'not written over');
        assert.deepEqual(working(t.store), [], 'AI does not come back when the other program lets go of it');
        t.clock.now += 60000;
        assert.deepEqual([working(t.store), t.store.status().held.by, working(t.other())], [[], 'file', []]);
        assert.deepEqual(JSON.parse(fs.readFileSync(t.holdFile, 'utf8')).off, ['reportModels', 'all'], 'both are held now');
    } finally { t.done(); }
});

test('"All AI off" that is saved while the small file is locked leaves that file, so what it holds off stays off', () => {
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_OFF });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['reportModels'] }));
        opens(t.holdFile, () => assert.equal(t.store.save({ all: false }).held, null), busy);
        assert.deepEqual([JSON.parse(t.ownText()).all, fs.existsSync(t.holdFile)], [false, true]);
        t.store.save({ all: true });
        assert.deepEqual([working(t.store), working(t.other())], [['pledgeCheck', 'translate'], ['pledgeCheck', 'translate']]);
    } finally { t.done(); }
});

test('a small file that is locked for a moment does not turn "one feature is held off" into "all AI is held off"', () => {
    let broken = true;
    let writes = 0;
    const t = failingSetup({ own: ONLY_TRANSLATE, aiopsStart: ADVISOR_OFF, failAiops: () => broken, failOwn: () => broken && ++writes > 1, failHold: () => broken });
    try {
        quietErrors(() => assert.throws(() => t.store.save({ reportModels: true, incidentAdvisor: true })));
        assert.deepEqual([t.store.status().held.by, working(t.store)], ['memory', ['translate']]);
        broken = false;
        t.clock.now += 60000;
        opens(t.holdFile, () => assert.deepEqual(working(t.store), [], 'nobody can know what it holds'), busy);
        assert.deepEqual(working(t.store), ['translate'], 'only the feature of the failed save stays off');
        t.clock.now += 60000;
        assert.deepEqual([working(t.store), JSON.parse(fs.readFileSync(t.holdFile, 'utf8')).off], [['translate'], ['reportModels']]);
    } finally { t.done(); }
});

test('a save is refused while the small file is locked, before anything is written, and the answer says why', () => {
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['all'] }));
        opens(t.holdFile, () => {
            const out = putAiSettings(t, { all: true, incidentAdvisor: false });
            assert.deepEqual([out.status, out.body.changed, out.rows], [500, [], []]);
            assert.match(out.body.error, /^Could not save the AI settings, so nothing was changed\. The small file that holds AI off, .*ai-settings-off\.json, could not be opened or removed\. Another program may be using it\.$/);
        }, busy);
        assert.deepEqual([JSON.parse(t.ownText()), t.aiops().advisor.enabled, working(t.store)], [ALL_WORK, true, []]);
    } finally { t.done(); }
    const stuck = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failRemove: () => true });
    try {
        fs.writeFileSync(stuck.holdFile, JSON.stringify({ off: ['all'] }));
        assert.match(putAiSettings(stuck, { all: true }).body.error, /nothing was changed\. The small file .* could not be opened or removed\./);
    } finally { stuck.done(); }
});

test('a small file that says it already is not written again', () => {
    let writes = 0;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => true, failHold: () => { writes += 1; return false; } });
    try {
        quietErrors(() => { for (let i = 0; i < 3; i++) assert.equal(t.store.save({ all: false }).held, 'file'); });
        assert.equal(writes, 1);
        fs.writeFileSync(t.holdFile, '{"off":["al'); // damaged: it holds AI off, but it is made good again
        quietErrors(() => t.store.save({ all: false }));
        assert.deepEqual([writes, JSON.parse(fs.readFileSync(t.holdFile, 'utf8')).off], [2, ['all']]);
    } finally { t.done(); }
});

test('"All AI off" pressed again once the settings file can be written is saved there, and the small file goes', () => {
    let full = true;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => full });
    try {
        quietErrors(() => t.store.save({ all: false }));
        assert.equal(fs.existsSync(t.holdFile), true);
        full = false;
        assert.equal(t.store.save({ all: false }).held, null);
        assert.deepEqual([fs.existsSync(t.holdFile), JSON.parse(t.ownText()).all, working(t.store)], [false, false, []]);
    } finally { t.done(); }
});

test('"All AI off" as the first save of a new PC switches off an advisor left on from before, so it does not come on with all AI later', () => {
    const t = failingSetup({ aiopsStart: ADVISOR_ON });
    try {
        assert.deepEqual([t.store.save({ all: false }).changed, t.aiops().advisor.enabled], [[], false]);
        t.store.save({ all: true });
        assert.deepEqual(working(t.store), []);
    } finally { t.done(); }
});

test('"All AI off" without the folder of the settings is held in memory, and still holds when the folder is back', () => {
    let gone = false;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
    const store = aiSettings.createStore({ file: () => { if (gone) throw new Error('the folder is gone (test)'); return t.file; }, aiops: { ...FINE, read: t.aiops, write: () => {} }, now: () => t.clock.now });
    try {
        assert.deepEqual(working(store), FEATURES);
        gone = true;
        quietErrors(() => {
            assert.equal(store.status().held, undefined, 'nothing is held yet, so the page names no small file');
            assert.equal(store.save({ all: false }).held, 'memory');
            assert.equal(store.status().held.by, 'memory', 'there is no small file, so the page does not name one');
        });
        gone = false;
        assert.deepEqual([working(store), fs.existsSync(t.holdFile)], [[], false]);
        t.clock.now += 60000;
        assert.deepEqual([working(store), store.status().held.by, working(t.other())], [[], 'file', []]);
    } finally { t.done(); }
});

test('the small file is flushed to the disk, so a power cut does not lose it', () => {
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => true });
    try {
        quietErrors(() => t.store.save({ all: false }));
        assert.deepEqual(t.count.holdOptions, { flush: true });
    } finally { t.done(); }
});

test('while the small file holds all AI off, a feature that only this server could hold off is not told as one that a restart brings back', () => {
    let writes = 0;
    const t = failingSetup({ own: OWN_OFF, aiopsStart: ADVISOR_OFF, failOwn: () => ++writes > 1, failHold: () => true, failRemove: () => true });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['all'] }));
        quietErrors(() => assert.throws(() => t.store.save({ all: true, reportModels: true }), (error) => { assert.deepEqual(error.changed, []); return true; }));
        assert.deepEqual(JSON.parse(t.ownText()), { ...OWN_OFF, all: true, reportModels: true }, 'it could not be put back');
        assert.deepEqual([t.store.status().held.by, working(t.store), working(t.other())], ['file', [], []]);
    } finally { t.done(); }
});

// ---------------------------------------------------------------- a save of several switches is all or nothing

// the example of a save that failed half way: the first file was written, the second was not
const TWO_FILES = { reportModels: true, translate: false, incidentAdvisor: true };
const ONLY_TRANSLATE = { ...OWN_OFF, all: true, translate: true };

test('a save of several switches that fails half way leaves every switch as it was', () => {
    const t = failingSetup({ own: ONLY_TRANSLATE, aiopsStart: ADVISOR_OFF, failAiops: () => true });
    try {
        assert.throws(() => t.store.save(TWO_FILES), (error) => { assert.deepEqual(error.changed, []); return true; });
        assert.deepEqual([JSON.parse(t.ownText()), working(t.store), working(t.other())], [ONLY_TRANSLATE, ['translate'], ['translate']]);
        assert.equal(fs.existsSync(t.holdFile), false);
    } finally { t.done(); }
});

test('what a failed save switched on and could not take back is held off, in the small file or in this server', () => {
    for (const by of ['file', 'memory']) {
        let writes = 0;
        let broken = true;
        const t = failingSetup({ own: ONLY_TRANSLATE, aiopsStart: ADVISOR_OFF, failAiops: () => broken, failOwn: () => broken && ++writes > 1, failHold: () => by === 'memory' });
        try {
            const lines = quietErrors(() => assert.throws(() => t.store.save(TWO_FILES), (error) => {
                assert.deepEqual(error.changed, [['translate', false]], `${by}: what went off stays off, and that is said`);
                return true;
            }));
            assert.equal(lines.filter((line) => /Could not put the AI settings back/.test(line)).length, 1, by);
            assert.equal(JSON.parse(t.ownText()).reportModels, true, `${by}: the settings file could not be put back`);
            assert.deepEqual(working(t.store), [], by);
            assert.deepEqual(working(t.other()), by === 'file' ? [] : ['reportModels'], by);
            const { held, settings } = t.store.status();
            assert.deepEqual([held.by, held.switches, settings.reportModels, settings.all], [by, ['reportModels'], false, true]);
            assert.match(held.text, by === 'file' ? /small file on the server keeps off what that save switched on, also after a restart/ : /off in this server, but the file says on: after a restart it can be on, and the kiosk server/);
            broken = false;
            assert.deepEqual(t.store.save({ reportModels: true }).changed, [['reportModels', true]]);
            assert.deepEqual([working(t.store), working(t.other()), t.store.status().held], [['reportModels'], ['reportModels'], undefined], by);
        } finally { t.done(); }
    }
});

// the store on two files that are kept in memory, so thousands of saves take a second. failing.now(n) says whether the
// n-th write or removal fails, failing.after() runs after each one
function memorySetup(own, advisorOn, holding) {
    const FILE = 'memory:ai-settings.json';
    const files = new Map();
    let stamp = 1n;
    const put = (name, value) => files.set(name, { text: JSON.stringify(value), at: stamp++ });
    const real = { read: fs.readFileSync, stat: fs.statSync };
    const missing = Object.assign(new Error('no such file (test)'), { code: 'ENOENT' });
    const found = (name) => { if (!files.has(name)) throw missing; return files.get(name); };
    const ours = (name) => String(name).startsWith('memory:');
    fs.readFileSync = (name, ...rest) => (ours(name) ? found(name).text : real.read(name, ...rest));
    fs.statSync = (name, ...rest) => (ours(name) ? { mtimeNs: found(name).at, ctimeNs: 1n, size: 1n, ino: 1n } : real.stat(name, ...rest));
    put(FILE, own);
    if (holding) put('memory:ai-settings-off.json', { off: holding });
    let aiops = { localAi: true, advisor: { enabled: advisorOn, model: MODEL } };
    let n = 0;
    const failing = { now: () => false, after: () => {} };
    const step = (write) => {
        if (failing.now(n++)) throw new Error('could not be written (test)');
        write();
        failing.after();
    };
    const make = () => aiSettings.createStore({
        file: () => FILE, now: () => 1e12,
        aiops: { ...FINE, read: () => aiops, write: (next) => step(() => { aiops = JSON.parse(JSON.stringify(next)); }) },
        writeJson: (name, value) => step(() => put(name, value)),
        removeFile: (name) => { found(name); step(() => files.delete(name)); }
    });
    return { store: make(), other: make, failing, done: () => { fs.readFileSync = real.read; fs.statSync = real.stat; } };
}

test('what a failed save left on in the settings file is held off, also when the small file is locked in the same moment', () => {
    const real = fs.readFileSync;
    let own = 0;
    const t = failingSetup({ own: { ...ALL_WORK, all: false }, aiopsStart: ADVISOR_OFF, failOwn: () => ++own > 1, failRemove: () => true });
    try {
        fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['translate'] }));
        // another program takes the small file as soon as the settings file is written
        fs.readFileSync = (name, ...rest) => (name === t.holdFile && own ? busy() : real(name, ...rest));
        const out = putAiSettings(t, { all: true });
        fs.readFileSync = real;
        assert.deepEqual([JSON.parse(t.ownText()).all, out.status, out.body.held.by, out.body.changed], [true, 500, 'memory', []]);
        assert.doesNotMatch(out.body.error, /nothing was changed/);
        assert.match(out.body.held.text, /The kiosk server \(port 3003\) follows the saved switches too/);
        assert.deepEqual(out.rows, [['AI_SETTING_ON', 'tester', 'ai_settings:all', null]]);
        assert.deepEqual(working(t.store), [], 'AI does not come on when the other program lets go');
    } finally { fs.readFileSync = real; t.done(); }
    // a switch that the small file lists itself is held for good once that file can be read again
    own = 0;
    const listed = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_OFF, failOwn: () => ++own > 1, failRemove: () => true });
    try {
        fs.writeFileSync(listed.holdFile, JSON.stringify({ off: ['translate'] }));
        fs.readFileSync = (name, ...rest) => (name === listed.holdFile && own ? busy() : real(name, ...rest));
        assert.equal(putAiSettings(listed, { translate: true }).status, 500);
        fs.readFileSync = real;
        assert.deepEqual([listed.store.status().held.by, listed.store.on('translate'), listed.other().on('translate')], ['file', false, false]);
    } finally { fs.readFileSync = real; listed.done(); }
});

test('what a failed save left on is found when the settings file is held after it, and when its write only looked as if it failed', () => {
    const real = fs.readFileSync;
    let held = false;
    const t = failingSetup({ own: ONLY_TRANSLATE, aiopsStart: ADVISOR_OFF, failAiops: () => { held = true; return true; }, failOwn: () => held });
    const late = failingSetup({ own: ONLY_TRANSLATE, aiopsStart: ADVISOR_OFF, afterOwn: () => { throw new Error('the write failed after the file was replaced (test)'); } });
    try {
        fs.readFileSync = (name, ...rest) => (name === t.file && held ? busy() : real(name, ...rest));
        assert.equal(putAiSettings(t, { pledgeCheck: true, incidentAdvisor: true }).status, 500);
        fs.readFileSync = real;
        assert.equal(putAiSettings(late, { pledgeCheck: true }).status, 500);
        for (const each of [t, late]) assert.deepEqual([JSON.parse(each.ownText()).pledgeCheck, working(each.store), working(each.other())], [true, ['translate'], ['translate']]);
    } finally { fs.readFileSync = real; t.done(); late.done(); }
});

test('an answer never says that nothing was changed while the kiosk server goes by a switch that could not be taken back', () => {
    const PART = 'The change could not be saved in full, and could not be taken back.';
    const both = { pledgeCheck: true, incidentAdvisor: true };
    for (const [name, body, failHold, error, rows] of [
        ['only this server holds it off', both, true, PART, [['AI_SETTING_ON', 'tester', 'ai_settings:pledgeCheck', null]]],
        ['the small file holds it off in both', both, false, 'Could not save the AI settings, so nothing was changed.', []],
        ['all AI off is saved first', { all: false, ...both }, true, PART, [['AI_SETTING_OFF', 'tester', 'ai_settings:all', null], ['AI_SETTING_ON', 'tester', 'ai_settings:pledgeCheck', null]]]
    ]) {
        let own = 0;
        const t = failingSetup({ own: ONLY_TRANSLATE, aiopsStart: ADVISOR_OFF, failAiops: () => true, failOwn: () => ++own > (body.all === false ? 2 : 1), failHold: () => failHold });
        try {
            const out = putAiSettings(t, body);
            assert.equal(JSON.parse(t.ownText()).pledgeCheck, true, `${name}: it could not be put back`);
            assert.deepEqual([out.status, out.body.error, out.rows], [500, error, rows], name);
            assert.equal(t.store.on('pledgeCheck'), false, name);
        } finally { t.done(); }
    }
    // a switch that was held off before is not this change
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => true, failHold: () => true });
    try {
        quietErrors(() => t.store.save({ all: false }));
        const out = putAiSettings(t, { translate: false });
        assert.deepEqual([out.body.error, out.body.held.by, out.rows], ['Could not save the AI settings, so nothing was changed.', 'memory', []]);
    } finally { t.done(); }
});

test('no fault of any write lets a feature work that was off and not asked for, and a failed save switches nothing on', () => {
    const keys = ['all', 'reportModels', 'incidentAdvisor'];
    const faults = [];
    for (let i = 0; i < 5; i++) faults.push([`only write ${i}`, (n) => n === i], [`every write from ${i} on`, (n) => n >= i]);
    const seen = { runs: 0, failed: 0, file: 0, memory: 0 };
    quietErrors(() => {
        for (const holding of [null, ['all'], ['reportModels']]) for (let b = 0; b < 8; b++) for (let r = 1; r < 27; r++) for (const [name, fault] of faults) {
            const own = { ...OWN_OFF, all: Boolean(b & 1), reportModels: Boolean(b & 2) };
            const request = {};
            keys.forEach((key, i) => { const pick = Math.floor(r / 3 ** i) % 3; if (pick) request[key] = pick === 2; });
            const t = memorySetup(own, Boolean(b & 4), holding);
            try {
                const label = JSON.stringify({ own, advisor: Boolean(b & 4), holding, request, name });
                const before = { saved: t.store.saved(), works: working(t.store) };
                // a feature may only come on when the request and the switches from before it say so together
                const next = { ...before.saved, ...request };
                const asked = (key) => next.all && next[key];
                const fresh = (list) => list.filter((key) => !before.works.includes(key));
                const kiosk = t.other(); // it can be asked between two writes
                const moments = new Set();
                t.failing.now = fault;
                t.failing.after = () => { for (const key of fresh(working(kiosk))) moments.add(key); };
                let error = null;
                try { t.store.save(request); } catch (e) { error = e; }
                t.failing.after = () => {};
                assert.deepEqual([...moments].filter((key) => !asked(key)), [], `not asked for, between two writes: ${label}`);
                const by = (t.store.status().held || {}).by;
                const after = { saved: t.store.saved(), works: working(t.store) };
                const restarted = working(t.other());
                assert.deepEqual(fresh(after.works).filter((key) => !asked(key)), [], `not asked for: ${label}`);
                assert.deepEqual(fresh(restarted).filter((key) => !asked(key)), [], `not asked for, after a restart: ${label}`);
                if (error) assert.deepEqual(fresh(after.works), [], `left on by a failed save: ${label}`);
                if (error && by !== 'memory') assert.deepEqual(fresh(restarted), [], `left on after a restart, without a word: ${label}`);
                if (request.all === false) assert.deepEqual(after.works, [], `all AI off did not work: ${label}`);
                if (request.all === false && by !== 'memory') assert.deepEqual(restarted, [], `all AI off did not last, without a word: ${label}`);
                if (error && request.all !== false && name.startsWith('only')) assert.deepEqual([after, error.changed], [before, []], `not as before: ${label}`);
                if (error) assert.deepEqual(error.changed.map(([key]) => key), aiSettings.KEYS.filter((key) => key in request && after.saved[key] !== before.saved[key]), `changed says something else: ${label}`);
                if (!error && !by) for (const [key, value] of Object.entries(request)) assert.deepEqual([after.saved[key], t.other().saved()[key]], [value, value], `answered as saved: ${label}`);
                seen.runs += 1;
                if (error) seen.failed += 1;
                if (by) seen[by] += 1;
            } finally { t.done(); }
        }
    });
    assert.equal(seen.runs, 3 * 8 * 26 * 10);
    assert.ok(seen.failed > 1000 && seen.file > 100 && seen.memory > 50, `every kind of outcome was met: ${JSON.stringify(seen)}`);
});

// ---------------------------------------------------------------- what the route answers for it

test('the route answers "All AI off" held by the small file as done, with what that means, and writes its audit row', () => {
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => true });
    try {
        const out = putAiSettings(t, { all: false });
        assert.deepEqual([out.status, out.body.success, out.body.held.by, out.body.settings.all, out.body.changed], [200, true, 'file', false, ['all']]);
        assert.deepEqual(out.body.effective, EFFECTIVE_OFF);
        assert.deepEqual(out.rows, [['AI_SETTING_OFF', 'tester', 'ai_settings:all', null]]);
    } finally { t.done(); }
});

test('the route never answers "All AI off" as saved when only this server holds it, and the audit row says so too', () => {
    for (const body of [{ all: false }, { all: false, incidentAdvisor: false }]) {
        const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => true, failHold: () => true });
        try {
            const out = putAiSettings(t, body);
            assert.deepEqual([out.status, out.body.success, out.body.held.by, out.body.settings.all, out.body.changed], [500, false, 'memory', false, ['all']]);
            assert.equal(out.body.error, 'Every AI feature is off in this server now, but that could not be saved.');
            assert.deepEqual(out.body.effective, EFFECTIVE_OFF);
            assert.deepEqual(out.rows, [['AI_ALL_OFF_NOT_SAVED', 'tester', 'ai_settings:all', null]]);
        } finally { t.done(); }
    }
});

test('every press on "All AI off" writes one audit row, also when AI was off already', () => {
    const t = failingSetup({ own: { ...OWN_OFF, reportModels: true }, aiopsStart: ADVISOR_OFF });
    try {
        for (const body of [{ all: false }, { ...OWN_OFF, reportModels: true, incidentAdvisor: false }]) {
            const out = putAiSettings(t, body);
            assert.deepEqual([out.status, out.body.changed], [200, []], 'nothing changed');
            assert.deepEqual(out.rows, [['AI_SETTING_OFF', 'tester', 'ai_settings:all', null]]);
        }
    } finally { t.done(); }
});

test('Audit Logs has a sentence for the press that could not be saved', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/audit.js'), 'utf8');
    const lists = source.slice(source.indexOf('const AUDIT_SENTENCES'), source.indexOf('};', source.indexOf('const AUDIT_NAMES')) + 2);
    const page = vm.createContext({});
    vm.runInContext(`${lists}\n${/function auditTargetText[\s\S]*?\n\}/.exec(source)[0]}\n${/function auditSentence[\s\S]*?\n\}/.exec(source)[0]}`, page);
    const say = (action) => ({ ...vm.runInContext(`auditSentence(${JSON.stringify({ action, target_type: 'ai_settings:all', target_id: null })})`, page) });
    assert.deepEqual(say('AI_SETTING_OFF'), { text: 'switched off all AI features', known: true });
    assert.deepEqual(say('AI_ALL_OFF_NOT_SAVED'), { text: 'switched off all AI features, but it could not be saved', known: true });
});

test('the route says that nothing was changed after a save of several switches failed half way, and writes no audit row', () => {
    const t = failingSetup({ own: ONLY_TRANSLATE, aiopsStart: ADVISOR_OFF, failAiops: () => true });
    try {
        const out = putAiSettings(t, TWO_FILES);
        assert.deepEqual([out.status, out.body.error, out.body.changed, out.rows], [500, 'Could not save the AI settings, so nothing was changed.', [], []]);
        assert.deepEqual(out.body.settings, { ...ALL_OFF, all: true, translate: true });
    } finally { t.done(); }
});

// ---------------------------------------------------------------- what the page says for it

const heldAnswer = (by, more = {}) => ({ ...pageAnswer({ ...ALL_OFF, translate: true }), held: { by, switches: ['all'], text: `the note for ${by}` }, ...more });

test('after "All AI off" that is not in the settings file the page never says saved, and shows the note of the server', async () => {
    for (const [name, put, calls] of [
        ['the small file holds it', { status: 200, body: { ...heldAnswer('file'), changed: ['all'] } }, ['PUT']],
        ['only this server holds it', { status: 500, body: { ...heldAnswer('memory'), success: false, error: 'Every AI feature is off in this server now, but that could not be saved.', changed: ['all'] } }, ['PUT']],
        ['the answer was lost', new TypeError('Failed to fetch'), ['PUT', 'GET']]
    ]) {
        const t = pageSetup({ put, get: { status: 200, body: heldAnswer('memory') }, drawn: true });
        t.page.setData(pageAnswer({ ...ALL_OFF, all: true, translate: true }, { ...EFFECTIVE_OFF, translate: true }));
        await t.page.saveAiSetting('all', false);
        assert.deepEqual(t.calls, calls, name);
        assert.equal(t.status.textContent, 'All AI features are off now, but not in the settings file. Read the note at the top of this page.', name);
        assert.equal(t.status.error, true, name);
        assert.deepEqual([t.master.checked, t.master.disabled], [false, false], `${name}: the switch shows off and can be used`);
        assert.deepEqual(t.page.state().ai, EFFECTIVE_OFF, name);
        assert.equal(t.notes['ai-settings-held'], name === 'the small file holds it' ? 'the note for file' : 'the note for memory', name);
    }
});

test('the note is there when the page is opened, stays after a save that failed, and goes with the first save that works', async () => {
    const t = pageSetup({ put: { status: 500, body: { ...heldAnswer('file'), success: false, error: 'Could not save the AI settings, so nothing was changed.', changed: [] } }, get: { status: 200, body: heldAnswer('file') }, drawn: true });
    await t.page.load();
    assert.equal(t.notes['ai-settings-held'], 'the note for file');
    await t.page.saveAiSetting('all', true);
    assert.equal(t.status.textContent, 'Not saved. Could not save the AI settings, so nothing was changed. Read the note at the top of this page.');
    assert.deepEqual([t.master.checked, t.notes['ai-settings-held']], [false, 'the note for file']);
    const works = pageSetup({ put: { status: 200, body: { ...pageAnswer({ ...ALL_OFF, all: true }), changed: ['all'] } }, get: { status: 200, body: heldAnswer('file') }, drawn: true });
    await works.page.load();
    await works.page.saveAiSetting('all', true);
    assert.equal(works.status.textContent, 'Saved: All AI features are on.');
    assert.equal(works.notes['ai-settings-held'], null);
});

test('a switch that the server refused is never called off, also when the server cannot read the switches and shows them all off', async () => {
    const all = { ...ALL_OFF, all: true, translate: true, reportModels: true };
    const blind = { ...pageAnswer(ALL_OFF), offAgain: true, fileNote: 'The file is held.', unreadable: true, success: false, error: 'Nothing was changed. The file is held.', changed: [] };
    const t = pageSetup({ put: { status: 500, body: blind }, get: new Error('not asked'), drawn: true });
    t.page.setData(pageAnswer(all));
    await t.page.saveAiSetting('translate', false);
    assert.deepEqual([t.calls, t.status.error, t.status.textContent], [['PUT'], true, 'Not saved. Nothing was changed. The file is held. Read the note at the top of this page.']);
    assert.equal(t.notes['ai-settings-held'], 'The file is held.');
    // a server that knows the switches shows them
    const knows = pageSetup({ put: { status: 500, body: { ...pageAnswer(all), success: false, error: 'Nothing was changed.', changed: [] } }, get: new Error('not asked'), drawn: true });
    knows.page.setData(pageAnswer(all));
    await knows.page.saveAiSetting('translate', false);
    assert.equal(knows.status.textContent, 'Not saved. Nothing was changed. The switches show what is saved now.');
    assert.equal(knows.master.checked, true, 'so all AI can be switched off');
    // the file of the advisor's switch, and a hold on another switch
    const held = { by: 'file', switches: ['pledgeCheck'], text: 'One switch is held off.' };
    for (const [body, status, words] of [
        [{ success: false, error: 'The other file is held.', problem: 'The other file is held.', changed: [] }, 500, 'Not saved. The other file is held. Read the note at the top of this page.'],
        [{ settings: { ...all, translate: false }, held, changed: ['translate'] }, 200, 'Saved: Translate to English is off.']
    ]) {
        const other = pageSetup({ put: { status, body: { ...pageAnswer(all), ...body } }, get: new Error('not asked'), drawn: true });
        other.page.setData(pageAnswer(all));
        await other.page.saveAiSetting('translate', false);
        assert.equal(other.status.textContent, words);
    }
    // an answer that was lost, and one that names the switch, are read again as before
    const part = { ...pageAnswer(all), success: false, error: 'Only a part.', changed: ['reportModels'] };
    for (const put of [new TypeError('Failed to fetch'), { status: 500, body: part }, { status: 500, body: { ...part, held } }]) {
        const lost = pageSetup({ put, get: { status: 200, body: pageAnswer({ ...all, reportModels: false }) }, drawn: true });
        lost.page.setData(pageAnswer(all));
        await lost.page.saveAiSetting('reportModels', false);
        assert.deepEqual([lost.calls, lost.status.textContent], [['PUT', 'GET'], 'Feedback Reports AI modes are off now. The first answer of the server failed, so the page checked again.']);
    }
});

test('while AI only counts as off, the page has a button that switches all AI off, and it goes once a file makes sure of it', async () => {
    const blind = { ...pageAnswer(ALL_OFF), offAgain: true, fileNote: 'The file is held.', unreadable: true };
    const shown = (t) => [t.elements['ai-settings-off-again'].hidden, t.elements['ai-settings-off-btn'].disabled];
    const holds = (by, more) => ({ ...pageAnswer(ALL_OFF), held: { by, switches: ['all'], text: `the note for ${by}` }, changed: [], ...more }); // off already, so nothing changed
    for (const [put, hidden, words] of [
        [{ status: 200, body: holds('file') }, true, 'All AI features are off now, but not in the settings file. Read the note at the top of this page.'],
        [{ status: 500, body: holds('memory', { offAgain: true, success: false, error: 'Not saved in a file.' }) }, false, 'All AI features are off now, but not in the settings file. Read the note at the top of this page.'],
        [{ status: 200, body: { ...pageAnswer(ALL_OFF), changed: [] } }, true, 'Saved: All AI features are off.']
    ]) {
        const t = pageSetup({ put, get: { status: 200, body: blind }, drawn: true });
        await t.page.load();
        assert.deepEqual([shown(t), t.master.checked, t.notes['ai-settings-held'], t.status.textContent], [[false, false], false, 'The file is held.', '']);
        const saving = t.page.saveAiSetting('all', false);
        assert.deepEqual(shown(t), [false, true], 'not twice');
        await saving;
        assert.deepEqual([shown(t), t.status.textContent], [[hidden, false], words]);
    }
    const reader = pageSetup({ get: { status: 200, body: blind }, drawn: true, role: 'admin' });
    await reader.page.load();
    assert.equal(shown(reader)[0], true, 'only a System Admin can switch');
    const fine = pageSetup({ get: { status: 200, body: { ...pageAnswer(ALL_OFF), problem: 'The other file is damaged.' } }, drawn: true });
    await fine.page.load();
    assert.deepEqual([shown(fine)[0], fine.notes['ai-settings-problem'], fine.notes['ai-settings-held']], [true, 'The other file is damaged.', null]);
});

test('the place for the note is on the AI Settings page, hidden until it is needed', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    const page = html.slice(html.indexOf('<div id="ai-settings-page"'), html.indexOf('id="ai-settings-rows"'));
    for (const id of ['held', 'problem']) assert.match(page, new RegExp(`<p id="ai-settings-${id}" class="ui-note ui-note-warn ui-note-file" role="status" hidden></p>`));
    assert.match(page, /<div id="ai-settings-off-again" class="ai-off-again" hidden><button type="button" class="[^"]+" id="ai-settings-off-btn" onclick="saveAiSetting\('all', false\)">Turn all AI off<\/button><\/div>/);
});

test('the AI Settings page shows no switch before the server said how they stand', async () => {
    let free;
    const t = pageSetup({ get: { status: 200, body: pageAnswer({ ...ALL_OFF, all: true }) }, hold: new Promise((resolve) => { free = resolve; }), drawn: true });
    t.page.uiPill = (tone, text) => text;
    const loading = t.page.load();
    assert.equal(t.master.disabled, true, 'nobody can press a switch that stands at off without knowing');
    assert.equal(t.elements['ai-settings-all-state'].innerHTML, '', 'neither On nor Off');
    assert.match(t.rows.innerHTML, /Loading the AI settings/);
    assert.equal(t.elements['ai-settings-off-again'].hidden, true);
    free();
    await loading;
    assert.equal(t.master.checked, true);
    assert.equal(t.master.disabled, false);
    assert.equal(t.elements['ai-settings-all-state'].innerHTML, 'On');
    assert.match(t.rows.innerHTML, /Translate to English/);
});

for (const [name, get, words] of [
    ['an error', { status: 500, body: { success: false, error: 'The settings are busy.' } }, 'Could not read the AI settings: The settings are busy.<'],
    ['no answer', new TypeError('Failed to fetch'), 'Could not read the AI settings.']
]) {
    test(`AI switches that could not be read are "Not known", never off (${name})`, async () => {
        for (const role of ['system_admin', 'admin']) {
            const t = pageSetup({ put: { status: 200, body: pageAnswer(ALL_OFF) }, get, drawn: true, role });
            t.page.uiPill = (tone, text) => text;
            t.page.setData(pageAnswer({ ...ALL_OFF, all: true })); // the page was open before and showed On
            await t.page.load();
            assert.equal(t.elements['ai-settings-all-state'].innerHTML, 'Not known', role);
            assert.equal(t.master.disabled, true, role);
            assert.ok(t.rows.innerHTML.includes(words), t.rows.innerHTML);
            assert.equal(t.page.state().data, null, 'nothing of the old answer comes back');
            assert.deepEqual([t.notes['ai-settings-held'], t.notes['ai-settings-problem']], [null, null]);
            // a System Admin can still ask for off, and the answer shows the switches again
            assert.equal(t.elements['ai-settings-off-again'].hidden, role !== 'system_admin', role);
            if (role !== 'system_admin') continue;
            assert.equal(t.elements['ai-settings-off-btn'].disabled, false);
            await t.page.saveAiSetting('all', false);
            assert.equal(t.elements['ai-settings-all-state'].innerHTML, 'Off');
            assert.equal(t.master.disabled, false);
        }
    });
}

test('a refresh fills the AI Settings page and every other admin page the way its link does', () => {
    const read = (file) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', file), 'utf8');
    const navigation = read('js/navigation.js');
    const show = navigation.slice(navigation.indexOf('function showPage(pageName)'));
    const links = [...read('admin.html').matchAll(/onclick="([^"]*showPage\('([a-z0-9-]+)'\)[^"]*)"/g)];
    assert.ok(links.length > 25, `${links.length} links`);
    assert.ok(links.some((link) => link[2] === 'ai-settings'));
    for (const [, press, name] of links) {
        assert.ok(show.includes(`pageName === '${name}'`), `a refresh leaves ${name} empty`);
        assert.doesNotMatch(press, /load[A-Z]/, `${name} is loaded by its link, so a refresh does not load it`);
    }
    assert.match(show, /pageName === 'ai-settings'\) \{\s+loadAiSettingsPage\(\);/);
    assert.match(read('admin.html'), /id="ai-settings-all" aria-label="All AI features" disabled>/, 'locked until the page knows');
});
test('after "All AI off" had to go into the small file, one more press puts it into the settings file and the note goes away', () => {
    let full = true;
    const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON, failOwn: () => full });
    try {
        quietErrors(() => t.store.save({ all: false }));
        for (const store of [t.store, t.other()]) assert.deepEqual([store.status().offAgain, store.status().held.by], [true, 'file'], 'the button is offered');
        full = false; // the other program let go
        assert.equal(t.store.status().offAgain, true);
        t.store.save({ all: false });
        for (const store of [t.store, t.other()]) assert.deepEqual([store.status().offAgain, store.status().held, working(store)], [undefined, undefined, []]);
        assert.deepEqual([JSON.parse(t.ownText()).all, fs.existsSync(t.holdFile)], [false, false]);
    } finally { t.done(); }
});

test('a settings file that can be opened again in the middle of an answer never gives "all off" without a word', () => {
    let changedInside = 0;
    for (let n = 0; n < 40; n++) {
        const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
        try {
            let calls = 0;
            quietErrors(() => opens(t.file, () => {
                const { settings, unreadable, effective } = t.store.status();
                if (calls > n) changedInside += 1;
                assert.ok(unreadable || (settings.all && effective.translate), `the file opens from call ${n + 1} on: ${JSON.stringify({ settings, unreadable })}`);
            }, (open) => { calls += 1; return calls <= n ? busy() : open(); }));
        } finally { t.done(); }
    }
    assert.ok(changedInside > 5, `the file was let go inside ${changedInside} of the 40 answers`);
});

test('a small file that is locked in the middle of a save never makes the other switches be saved as off', () => {
    let refused = 0, saved = 0;
    for (let from = 0; from < 24; from++) {
        for (const calls of [1, 2, 3, 99]) {
            const t = failingSetup({ own: ALL_WORK, aiopsStart: ADVISOR_ON });
            try {
                fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['pledgeCheck'] }));
                let call = 0, result = null;
                quietErrors(() => opens(t.holdFile, () => {
                    try { result = t.store.save({ pledgeCheck: true }); saved += 1; } catch (error) { refused += 1; assert.deepEqual(error.changed || [], [], error.message); }
                }, (open) => { call += 1; return call > from && call <= from + calls ? busy() : open(); }));
                const place = `locked from call ${from + 1} for ${calls}`;
                assert.equal(JSON.parse(t.ownText()).all, true, place);
                t.clock.now += 60000;
                assert.equal(t.other().on('translate'), true, place);
                if (result) assert.equal(t.other().on('pledgeCheck'), true, `saved means that it is on, ${place}`);
            } finally { t.done(); }
        }
    }
    assert.ok(refused > 3 && saved > 3, `${refused} refused, ${saved} saved`);
});

test('a switch that is still held off is never told as switched on, whenever another program takes both files', () => {
    const real = fs.readFileSync;
    let told = 0, failed = 0;
    for (let from = 0; from < 24; from++) {
        for (const calls of [1, 3, 99]) {
            let call = 0;
            const taken = () => call > from && call <= from + calls;
            const t = failingSetup({ own: { ...ALL_WORK, translate: false }, aiopsStart: ADVISOR_ON, failRemove: taken, failOwn: taken });
            try {
                fs.writeFileSync(t.holdFile, JSON.stringify({ off: ['pledgeCheck'] }));
                fs.readFileSync = (name, ...rest) => {
                    if (name !== t.file && name !== t.holdFile) return real(name, ...rest);
                    call += 1;
                    return taken() ? busy() : real(name, ...rest);
                };
                let changed;
                quietErrors(() => { try { changed = t.store.save({ pledgeCheck: true, translate: true }).changed; } catch (error) { failed += 1; changed = error.changed || []; } });
                call = -1e9; // both let go
                t.clock.now += 60000;
                for (const [key, value] of changed) { told += 1; if (value) assert.equal(t.other().on(key), true, `${key} is told as on, taken from call ${from + 1} for ${calls}`); }
            } finally { fs.readFileSync = real; t.done(); }
        }
    }
    assert.ok(told > 20 && failed > 5, `${told} told, ${failed} saves failed`);
});

// what stands on the page when the switches are not known
const shown = (t) => ({
    text: /<p class="ui-empty">(.*)<\/p>/.exec(t.rows.innerHTML)?.[1], state: t.elements['ai-settings-all-state'].innerHTML, on: t.master.checked, locked: t.master.disabled,
    offOffered: !t.elements['ai-settings-off-again'].hidden, offWorks: t.elements['ai-settings-off-btn'].disabled === false
});
const NOT_KNOWN = { text: 'Could not read the AI settings.', state: 'Not known', on: false, locked: true, offOffered: true, offWorks: true };
const drawnPage = (options) => { const t = pageSetup({ drawn: true, ...options }); t.page.uiPill = (tone, words) => words; return t; };

test('switches that could not be read are not known, never off, and a System Admin can still ask for off', async () => {
    const t = drawnPage({ put: null, get: { status: 500, body: { success: false, error: 'Could not read the AI settings.' } } });
    await t.page.load();
    assert.deepEqual(shown(t), NOT_KNOWN, 'and the sentence of the server is not said twice');
    const other = drawnPage({ put: null, get: { status: 500, body: { success: false, error: 'The disk is full.' } }, role: 'admin' });
    await other.page.load();
    assert.deepEqual(shown(other), { ...NOT_KNOWN, text: 'Could not read the AI settings: The disk is full.', offOffered: false, offWorks: false });
});

test('when a press on off and the read after it both fail, the page still says that the switches are not known', async () => {
    const t = drawnPage({ put: new TypeError('Failed to fetch'), get: { status: 500, body: { success: false } } });
    await t.page.load();
    await t.page.saveAiSetting('all', false);
    assert.deepEqual(t.calls, ['GET', 'PUT', 'GET']);
    assert.equal(t.page.state().data, null);
    assert.deepEqual(shown(t), NOT_KNOWN);
    assert.match(t.status.textContent, /^Could not check whether this was saved\./);
    // the same after the page was opened again in between, and the button works a second time
    await t.page.load();
    assert.equal(t.status.textContent, '', 'the line of the last visit is gone');
    await t.page.saveAiSetting('all', false);
    assert.deepEqual([shown(t), t.calls.filter((method) => method === 'PUT').length], [NOT_KNOWN, 2]);
});

test('two presses at once save once', async () => {
    const answer = { ...pageAnswer(ALL_OFF), changed: ['all'] };
    const t = drawnPage({ put: { status: 200, body: answer }, get: new Error('not asked') });
    t.page.setData(pageAnswer({ ...ALL_OFF, all: true }));
    await Promise.all([t.page.saveAiSetting('all', false), t.page.saveAiSetting('all', false), t.page.saveAiSetting('translate', true)]);
    assert.deepEqual([t.calls, t.status.textContent], [['PUT'], 'Saved: All AI features are off.']);
    await t.page.saveAiSetting('all', false);
    assert.deepEqual(t.calls, ['PUT', 'PUT'], 'a later press is a save of its own');
});

test('opening the page again clears the line of the last visit, but not while a save runs', async () => {
    const answer = { ...pageAnswer(ALL_OFF), changed: ['all'] };
    const t = drawnPage({ put: { status: 200, body: answer }, get: { status: 200, body: pageAnswer(ALL_OFF) } });
    t.page.setData(pageAnswer({ ...ALL_OFF, all: true }));
    const real = t.page.fetch;
    let go;
    t.page.fetch = async (url, options) => { if (options && options.method === 'PUT') await new Promise((resolve) => { go = resolve; }); return real(url, options); };
    const save = t.page.saveAiSetting('all', false);
    await t.page.load();
    assert.equal(t.status.textContent, 'Saving: All AI features off');
    go();
    await save;
    assert.equal(t.status.textContent, 'Saved: All AI features are off.');
    await t.page.load();
    assert.equal(t.status.textContent, '');
});

test('a page opened again while a save runs never stays at loading when the save and its check fail', async () => {
    const t = drawnPage({ put: null, get: { status: 500, body: { success: false } } });
    await t.page.load();
    let putFails, firstRead, reads = 0;
    t.page.fetch = async (url, options = {}) => {
        if (options.method === 'PUT') return new Promise((resolve, reject) => { putFails = () => reject(new TypeError('Failed to fetch')); });
        reads += 1;
        if (reads === 1) await new Promise((resolve) => { firstRead = resolve; });
        return { ok: false, status: 500, json: async () => ({ success: false }) };
    };
    const save = t.page.saveAiSetting('all', false);
    const opened = t.page.load();
    assert.equal(shown(t).text, 'Loading the AI settings');
    putFails();
    await save;
    firstRead(); // the read of the page answers last, and its answer is older than the save
    await opened;
    assert.deepEqual([shown(t), reads], [NOT_KNOWN, 2]);
});
// <Jun Kai end>
