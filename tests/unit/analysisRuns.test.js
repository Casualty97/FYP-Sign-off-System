// Owner: Role 3, Jun Kai.
// Unit tests for two feedback analyses at the same time (backend/features/admin/analysisRuns.js and the route
// /feedback-insight-summary): everybody gets an answer, and a run that nobody waits for stops its work. The route runs in a
// small web server with a stand in database and a stand in model, so real connections are closed. Loading the whole
// route file of the admin pages starts its jobs, so only this route runs here. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const Module = require('module');

const FILE = path.resolve(__dirname, '../../backend/features/admin/routes.js');
const source = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
const from = source.indexOf("\nrouter.get('/feedback-insight-summary'"), text = source.slice(from, source.indexOf('\n// ==================== 8. ARCHIVE', from));
const { REPLACED_TEXT, begin } = require('../../backend/features/admin/analysisRuns');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const modes = { RULE_BASED: 'rule-based', XENOVA: 'xenova', LOCALGPT: 'localgpt', QWEN: 'qwen', GEMMA: 'gemma' };
let rows = [], dbMs = 0, modelMs = 0, asked = [], errors = [], broken = '', save = async () => {}, read;
const stand = {
    auth: {}, require: Module.createRequire(FILE), analysis_modes: modes, aiSettings: { on: () => true }, LOCAL_AI_OFF_TEXT: 'off', forLog: String,
    db: { all: (sql, params, done) => read(done) },
    throwIfAnalysisAborted: (signal) => { if (signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' }); },
    getAnalysisModelName: (mode) => mode, normalizeInsightText: (value) => String(value), isUsefulInsightText: () => true, rulesCanRead: () => true, judge: require('../../backend/features/analysis/wordRules').judge,
    feedbackAnalysisCacheStore: { normalizeAnalysisText: (value) => value, getMany: async () => new Map(), saveMany: () => save() },
    feedbackModels: require('../../backend/features/admin/feedbackModels'),
    classifySentiment: async (value, mode) => { asked.push(mode + ' ' + value); if (mode + ' ' + value === broken) throw new Error('the model is gone'); if (mode !== 'rule-based') await sleep(modelMs); return 'neutral'; },
    buildInsightCategories: () => [], buildSuggestedActions: () => [], feedbackSummary: () => ({}), INSIGHT_CONCERN_CATEGORIES: [], INSIGHT_COMPLIMENT_CATEGORIES: [],
    console: { debug() {}, log() {}, error: (...said) => errors.push(said.join(' ')) }
};
const app = express();
const router = { get: (url, auth, handler) => app.get(url, handler) };
new Function('router', ...Object.keys(stand), text)(router, ...Object.values(stand));

let server;
test.before(() => new Promise((resolve) => { server = http.createServer(app).listen(0, '127.0.0.1', resolve); }));
test.after(() => { server.closeAllConnections(); server.close(); });
test.beforeEach(() => { rows = Array.from({ length: 10 }, (_, i) => ({ text: 'It was fun ' + i })); dbMs = 40; modelMs = 20; broken = ''; save = async () => {}; asked = []; errors = []; read = (done) => setTimeout(done, dbMs, null, rows); });

// { answer, leave }: the answer is null when none came in time or the browser left
function press(mode) {
    let request;
    const t0 = Date.now(), answer = new Promise((resolve) => {
        request = http.get({ host: '127.0.0.1', port: server.address().port, path: '/feedback-insight-summary?mode=' + mode, agent: false }, (res) => {
            let body = ''; res.on('data', (part) => { body += part; }); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body), ms: Date.now() - t0 }));
        });
        request.on('error', () => resolve(null));
        setTimeout(resolve, 3000, null).unref();
    });
    return { answer, leave: () => request.destroy() };
}

test('a mode that is not on the list is refused before anything is read', async () => {
    for (const mode of ['anything', 'constructor', '%20']) assert.deepEqual([(await press(mode).answer).status, asked], [400, []], mode);
});

test('a browser that left before the analysis began stops nobody and starts nothing', () => {
    const response = (destroyed) => ({ destroyed, headersSent: false, told: 0, on() {}, status() { return this; }, json() { this.told += 1; } });
    const working = response(false), first = begin(working, true), late = begin(response(true), true);
    assert.deepEqual([first.aborted, working.told, late.aborted], [false, 0, true]);
    assert.deepEqual([begin(response(false), true).aborted, first.aborted, working.told], [false, true, 1], 'the next one does replace it');
});

test('two people press Analyze at the same moment: both get the rule-based result', async () => {
    for (const gap of [0, 20, 60]) {
        const first = press('rule-based'); await sleep(gap);
        const second = press('rule-based'), answers = await Promise.all([first.answer, second.answer]);
        assert.deepEqual(answers.map((a) => a && [a.status, a.body.sentiment.total]), [[200, 10], [200, 10]], `${gap} ms between them`);
    }
});

test('a newer run in a model mode stops the older one, which is told at once', async () => {
    for (const gap of [10, 90]) { // while the database reads, and while the model works
        asked = [];
        const first = press('qwen'); await sleep(gap);
        const second = press('gemma'), told = await first.answer, before = asked.filter((a) => a.startsWith('qwen')).length;
        assert.deepEqual([told.status, told.body], [409, { success: false, error: REPLACED_TEXT, replaced: true }]);
        assert.ok(told.ms < gap + 150, `told after ${told.ms} ms`);
        assert.deepEqual([(await second.answer).status, asked.filter((a) => a.startsWith('gemma')).length], [200, 10]);
        assert.ok(asked.filter((a) => a.startsWith('qwen')).length <= before + 1 && before < 10, 'the older run asks the model nothing more');
    }
    assert.deepEqual(errors, []);
});

test('a rule-based run beside a model run stops nothing, in both orders', async () => {
    for (const [a, b] of [['qwen', 'rule-based'], ['rule-based', 'qwen']]) {
        const first = press(a); await sleep(15);
        const second = press(b);
        assert.deepEqual([(await first.answer).status, (await second.answer).status], [200, 200], `${a}, then ${b}`);
    }
});

test('a run whose page was closed stops its work', async () => {
    const run = press('qwen'); await sleep(110);
    run.leave(); await sleep(40);
    const after = asked.length;
    await sleep(150);
    assert.ok(after > 0 && after < 10, `${after} texts were asked`);
    assert.equal(asked.length, after);
    assert.equal((await press('gemma').answer).status, 200, 'and the next run is not held up');
    assert.deepEqual(errors, []);
});

test('a run that is replaced while its answers are saved, or while the database fails, gives one answer', async () => {
    for (const at of ['', 'qwen It was fun 5']) { // every text has its answer, or the model failed at the sixth
        let saved;
        const saving = new Promise((resolve) => { save = () => { save = async () => {}; resolve(); return new Promise((done) => { saved = done; }); }; });
        broken = at;
        const first = press('qwen'); await saving;
        const second = press('gemma'), told = await first.answer;
        saved(); // the older run goes on from here, and has nothing left to say
        assert.deepEqual([told.status, told.body.replaced, (await second.answer).status, errors], [409, true, 200, []]);
    }
    const waiting = [], reads = (count) => new Promise((resolve) => { read = (done) => { if (waiting.push(done) === count) resolve(); }; });
    let begun = reads(1); // the database holds both questions, and then it fails
    const third = press('qwen'); await begun;
    begun = reads(2);
    const fourth = press('gemma'); await begun;
    for (const done of waiting) done(new Error('gone'));
    assert.deepEqual([(await third.answer).status, (await fourth.answer).status, errors.length], [409, 500, 1]);
});

test('a finished run is not replaced later', async () => {
    assert.equal((await press('qwen').answer).status, 200);
    assert.equal((await press('qwen').answer).status, 200);
    assert.deepEqual(errors, []);
});
// <Jun Kai end>
