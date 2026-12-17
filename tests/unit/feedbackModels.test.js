// Owner: Role 3, Jun Kai.
// Feedback Reports' model modes (backend/features/admin/feedbackModels.js) when the model cannot answer: a call that
// fails or takes too long must stop the analysis with a message that names the model, and must never be counted or
// cached as a "neutral" comment. The HTTP call is a fake, so these tests say nothing about a real Ollama.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fm = require('../../backend/features/admin/feedbackModels');

const items = (...texts) => texts.map((text) => ({ text, normalizedText: text.toLowerCase() }));
const httpError = (props) => Object.assign(new Error(props.message || 'request failed'), props);

test('a model that answers: a structured answer per comment, asked with the JSON schema and the time limit', async () => {
    const calls = [];
    const post = async (url, body, options) => {
        calls.push({ url, body, options });
        return { data: { response: '{"sentiment": "positive"}', done: true, done_reason: 'stop' } };
    };
    const word = await fm.askOllama({ name: 'Qwen AI', model: 'qwen2.5:3b', text: 'great day', url: 'http://x', post });
    assert.equal(word, 'positive');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://x/api/generate');
    assert.equal(calls[0].body.model, 'qwen2.5:3b');
    assert.equal(calls[0].body.stream, false);
    assert.equal(calls[0].options.timeout, fm.TIMEOUT_MS);
    assert.ok(fm.TIMEOUT_MS > 0 && fm.TIMEOUT_MS <= 120 * 1000);
    // the reply is held to the schema by Ollama: one field, one of the three words, and the same answer every time
    assert.deepEqual(calls[0].body.format, {
        type: 'object',
        properties: { sentiment: { type: 'string', enum: ['positive', 'negative', 'neutral'] } },
        required: ['sentiment']
    });
    assert.equal(calls[0].body.options.temperature, 0);
    assert.match(calls[0].body.prompt, /Text: "great day"/);
});

test('a structured answer is read strictly: only {"sentiment": one of the three words}, whole and finished', () => {
    assert.equal(fm.readAnswer({ response: '{"sentiment":"negative"}', done: true }), 'negative');
    assert.equal(fm.readAnswer({ response: ' {"sentiment": "neutral"}\n', done: true, done_reason: 'stop' }), 'neutral');
    // the free text reply from the review that the old first word rule read as positive
    assert.equal(fm.readAnswer({ response: 'Positive in some respects but overall negative', done: true }), null);
    const notAnswers = [
        ' Positive.', 'positive', '"positive"', '["positive"]', '{}', 'null', '', undefined,
        '{"sentiment":"Positive"}', '{"sentiment":"mixed"}', '{"sentiment":""}', '{"sentiment":null}',
        '{"sentiment":["positive"]}', '{"sentiment":"positive","reason":"friendly staff"}', '{"label":"positive"}',
        '{"sentiment":"positive"', '{"sentiment":"positive"} and overall negative'
    ];
    for (const response of notAnswers) {
        assert.equal(fm.readAnswer({ response, done: true }), null, String(response));
    }
    // a reply that was cut short is not an answer, even when what arrived looks like one
    assert.equal(fm.readAnswer({ response: '{"sentiment":"positive"}', done: false }), null);
    assert.equal(fm.readAnswer({ response: '{"sentiment":"positive"}', done: true, done_reason: 'length' }), null);
    assert.equal(fm.readAnswer(undefined), null);
});

test('a reply that does not say it finished is not an answer', () => {
    const answer = '{"sentiment":"positive"}';
    // no done field, or done given as something other than true
    for (const done of [undefined, null, 'true', 1]) {
        assert.equal(fm.readAnswer({ response: answer, done }), null, String(done));
    }
    // finished for another reason than a normal stop
    for (const reason of ['unload', 'load', '', null]) {
        assert.equal(fm.readAnswer({ response: answer, done: true, done_reason: reason }), null, String(reason));
    }
    // the shape a real Ollama 0.40.19 reply had on 18 December 2026, and an older Ollama that gives no done_reason
    assert.equal(fm.readAnswer({ response: '{ "sentiment": "positive" }', done: true, done_reason: 'stop' }), 'positive');
    assert.equal(fm.readAnswer({ response: answer, done: true }), 'positive');
    assert.equal(fm.wordOf, undefined, 'the old free text reader is gone');
});

test('Ollama not running, too slow or without the model: an error that names the model, never "neutral"', async () => {
    const cases = [
        [httpError({ code: 'ECONNREFUSED' }), /Gemma AI is not available \(Ollama is not running\)/],
        [httpError({ code: 'ECONNABORTED', message: 'timeout of 60000ms exceeded' }), /Gemma AI is not available \(no answer within 60 s\)/],
        [httpError({ response: { status: 404 } }), /Gemma AI is not available \(the model is not installed in Ollama\)/],
        [httpError({ response: { status: 500 }, message: 'Request failed with status code 500' }), /Gemma AI is not available \(Request failed with status code 500\)/]
    ];
    for (const [error, expected] of cases) {
        const post = async () => { throw error; };
        await assert.rejects(fm.askOllama({ name: 'Gemma AI', model: 'gemma2:2b', text: 'ok', post }), (e) => {
            assert.equal(e.name, 'ModelUnavailable');
            assert.match(e.message, expected);
            return true;
        });
    }
});

test('a run that was replaced or left is a cancel, not a dead model', async () => {
    const controller = new AbortController();
    const post = async () => {
        controller.abort();
        throw httpError({ name: 'CanceledError', code: 'ERR_CANCELED', message: 'canceled' });
    };
    await assert.rejects(fm.askOllama({ name: 'Qwen AI', model: 'qwen2.5:3b', text: 'ok', signal: controller.signal, post }), { name: 'AbortError' });
    // the Xenova engine's catch goes through the same check
    assert.equal(fm.unavailable('Xenova AI', new Error('anything'), controller.signal).name, 'AbortError');
    assert.equal(fm.unavailable('Xenova AI', new Error('no model files')).name, 'ModelUnavailable');
});

test('the first failed call stops the run: no more calls, the answers so far are kept, the failed comment is not counted', async () => {
    const asked = [];
    const classify = async (text) => {
        asked.push(text);
        if (text === 'c') throw fm.unavailable('Qwen AI', httpError({ code: 'ECONNREFUSED' }));
        return text === 'a' ? 'positive' : 'negative';
    };
    const run = await fm.analyseAll({ items: items('a', 'b', 'c', 'd', 'e'), classify });
    assert.deepEqual(asked, ['a', 'b', 'c']);
    assert.deepEqual([...run.byText.entries()], [['a', 'positive'], ['b', 'negative']]);
    assert.deepEqual(run.fresh, [{ text: 'a', sentiment: 'positive' }, { text: 'b', sentiment: 'negative' }]);
    assert.equal(run.byText.has('c'), false);
    assert.match(run.failure, /Qwen AI is not available/);
    const text = fm.failureText(run.failure, run.byText.size, 5);
    assert.match(text, /stopped after 2 of 5 comments/);
    assert.match(text, /Rule Based Analysis/);
});

test('a model answer that is not one of the three words stops the run and is never counted or cached as neutral', async () => {
    const replies = { a: '{"sentiment":"positive"}', b: 'Positive in some respects but overall negative', c: '{"sentiment":"neutral"}' };
    const post = async (url, body) => ({ data: { response: replies[body.prompt.match(/Text: "(.)"/)[1]], done: true, done_reason: 'stop' } });
    const classify = (text) => fm.askOllama({ name: 'Qwen AI', model: 'qwen2.5:3b', text, url: 'http://x', post });
    await assert.rejects(classify('b'), { name: 'ModelUnreadable', message: /Qwen AI did not answer with one of the words/ });
    const run = await fm.analyseAll({ items: items('a', 'b', 'c'), classify });
    assert.deepEqual([...run.byText.entries()], [['a', 'positive']]);
    assert.deepEqual(run.fresh, [{ text: 'a', sentiment: 'positive' }], 'only the readable answer goes to the cache');
    assert.match(run.failure, /did not answer with one of the words/);
});

test('cached answers are used without asking the model, and only new answers are returned for the cache', async () => {
    const asked = [];
    const classify = async (text) => { asked.push(text); return 'neutral'; };
    const cached = new Map([['a', { sentiment: 'positive' }]]);
    const run = await fm.analyseAll({ items: items('a', 'b'), cached, classify });
    assert.deepEqual(asked, ['b']);
    assert.equal(run.byText.get('a'), 'positive');
    assert.deepEqual(run.fresh, [{ text: 'b', sentiment: 'neutral' }]);
    assert.equal(run.failure, undefined);
    assert.equal(run.switchedOff, undefined);

    // a cached answer that is not one of the three words is asked again, and an engine answer that is not one stops the run
    asked.length = 0;
    const odd = await fm.analyseAll({ items: items('a'), cached: new Map([['a', { sentiment: 'mixed' }]]), classify });
    assert.deepEqual(asked, ['a']);
    assert.equal(odd.byText.get('a'), 'neutral');
    const bad = await fm.analyseAll({ items: items('a'), classify: async () => undefined });
    assert.match(bad.failure, /not positive, negative or neutral/);
    assert.deepEqual(bad.fresh, []);
});

test('model modes switched off during a run: the answer that comes back after it is dropped and nothing more is asked', async () => {
    let on = true;
    const asked = [];
    const classify = async (text) => {
        asked.push(text);
        if (text === 'b') on = false; // the admin switches the model modes off while this comment is with the model
        return 'positive';
    };
    const run = await fm.analyseAll({ items: items('a', 'b', 'c'), classify, stillOn: () => on });
    assert.deepEqual(asked, ['a', 'b']);
    assert.equal(run.switchedOff, true);
    assert.deepEqual([...run.byText.keys()], ['a']);
    assert.deepEqual(run.fresh, [{ text: 'a', sentiment: 'positive' }]);

    const off = await fm.analyseAll({ items: items('a'), cached: new Map([['a', { sentiment: 'negative' }]]), classify, stillOn: () => false });
    assert.equal(off.switchedOff, true);
    assert.equal(off.byText.size, 0);
});

test('a cancel during a run is passed on as a cancel, not reported as a failure', async () => {
    const controller = new AbortController();
    const classify = async () => {
        controller.abort();
        throw httpError({ name: 'CanceledError', message: 'canceled' });
    };
    await assert.rejects(fm.analyseAll({ items: items('a', 'b'), classify, signal: controller.signal }), { name: 'AbortError' });
});

test('the Feedback Reports route uses these checks, and no model engine turns a failure into "neutral"', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../backend/features/admin/routes.js'), 'utf8');
    for (const name of ['analyzeWithXenova', 'analyzeWithLocalGPT', 'analyzeWithQwen', 'analyzeWithGemma']) {
        const start = src.indexOf(`async function ${name}(`);
        assert.ok(start > 0, `${name} found`);
        const body = src.slice(start, src.indexOf('\n}', start));
        const afterCatch = body.includes('catch') ? body.slice(body.indexOf('catch')) : '';
        assert.ok(!afterCatch.includes("'neutral'"), `${name} must not return neutral after a failure`);
        assert.ok(body.includes('feedbackModels.'), `${name} goes through feedbackModels.js`);
    }
    assert.match(src, /feedbackModels\.analyseAll\(/);
    assert.match(src, /stillOn: \(\) => !usesModel \|\| aiSettings\.on\('reportModels'\)/);
});
// <Jun Kai end>
