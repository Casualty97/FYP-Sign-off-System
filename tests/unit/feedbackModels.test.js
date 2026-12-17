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

test('a model that answers: one word per comment, with the time limit passed to the call', async () => {
    const calls = [];
    const post = async (url, body, options) => {
        calls.push({ url, body, options });
        return { data: { response: ' Positive.' } };
    };
    const word = await fm.askOllama({ name: 'Qwen AI', model: 'qwen2.5:3b', text: 'great day', url: 'http://x', post });
    assert.equal(word, 'positive');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://x/api/generate');
    assert.equal(calls[0].body.model, 'qwen2.5:3b');
    assert.equal(calls[0].options.timeout, fm.TIMEOUT_MS);
    assert.ok(fm.TIMEOUT_MS > 0 && fm.TIMEOUT_MS <= 120 * 1000);
    assert.equal(fm.wordOf('NEGATIVE'), 'negative');
    assert.equal(fm.wordOf('"Neutral"'), 'neutral');
    assert.equal(fm.wordOf('Sentiment: positive'), 'positive');
    // a small model (phi3) answers first and then keeps writing; the first word is its answer
    assert.equal(fm.wordOf('Positive\n\nInstruction: Much more difficult, not neutral or negative'), 'positive');
    // an answer that is not exactly one of the words is not readable, so it is never counted as neutral
    // a reply that repeats the choices or hedges right after the first word is not an answer
    for (const reply of ['positive or negative', 'Positive, negative, or neutral', 'Neutral - not positive', 'Negative, no positive']) {
        assert.equal(fm.wordOf(reply), null, reply);
    }
    for (const reply of ['not sure', undefined, '', 'either positive or negative', 'not positive', 'Neither positive nor negative', 'positively', 'mixed']) {
        assert.equal(fm.wordOf(reply), null, String(reply));
    }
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
    const replies = { a: 'Positive.', b: 'I think it is not positive', c: 'neutral' };
    const post = async (url, body) => ({ data: { response: replies[body.prompt.match(/Text: "(.)"/)[1]] } });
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
