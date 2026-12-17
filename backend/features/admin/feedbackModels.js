// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The model modes of Feedback Reports (LocalGPT, Qwen, Gemma through Ollama, and Xenova AI). Each comment used to be
// counted as "neutral" when its model call failed, and a call had no time limit, so a stopped or hanging model gave a
// wrong result instead of an error. Now a call that fails or takes too long stops the whole analysis with a message
// that names the model, and a failure is never counted or cached as an answer. Ollama is asked for a structured
// answer (a JSON schema with the three words) and the reply is checked strictly, instead of guessing at free text.
const axios = require('axios');

const TIMEOUT_MS = 60 * 1000; // the first call also loads the model, which can take a while on a CPU

function abortError() {
    const error = new Error('Feedback analysis was cancelled');
    error.name = 'AbortError';
    return error;
}

const WORDS = ['positive', 'negative', 'neutral'];

// The answer asked of Ollama as a JSON schema (its structured output): one field, sentiment, that is one of the three
// words. Ollama holds the model's reply to this shape, so the reply is no longer free text that has to be guessed at
// ("Positive in some respects but overall negative" used to be read as positive because it starts with that word).
const ANSWER_FORMAT = {
    type: 'object',
    properties: { sentiment: { type: 'string', enum: WORDS } },
    required: ['sentiment']
};

// One Ollama reply read strictly: only a JSON object with exactly the field sentiment, set to one of the three words
// in lower case, is an answer. The reply must also say it is finished: done true, and a stop reason of "stop" when it
// gives one (Ollama versions before done_reason give none). A reply that is not done, does not say, or stopped for
// another reason (its length limit, a model unload) is not an answer, even when what arrived looks like one.
// Anything else gives null, which stops the run like a failed call, so it is never counted as a neutral comment.
function readAnswer(data) {
    if (!data || data.done !== true) return null;
    if (data.done_reason !== undefined && data.done_reason !== 'stop') return null;
    let parsed;
    try {
        parsed = JSON.parse(String(data.response));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed);
    if (keys.length !== 1 || keys[0] !== 'sentiment') return null;
    return WORDS.includes(parsed.sentiment) ? parsed.sentiment : null;
}

// A failed call as a "model unavailable" error that names the model, or the cancel itself when the run was replaced
// or the page left (axios calls that a CanceledError, so the signal decides, not the error's name)
function unavailable(name, error, signal) {
    if ((signal && signal.aborted) || (error && error.name === 'AbortError')) return abortError();
    const code = error && error.code;
    const status = error && error.response && error.response.status;
    let reason = (error && error.message) || 'unknown error';
    if (code === 'ECONNREFUSED') reason = 'Ollama is not running';
    else if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') reason = `no answer within ${Math.round(TIMEOUT_MS / 1000)} s`;
    else if (status === 404) reason = 'the model is not installed in Ollama';
    const out = new Error(`${name} is not available (${reason})`);
    out.name = 'ModelUnavailable';
    return out;
}

// One comment to one Ollama model; post is axios.post (a fake in the tests). Temperature 0 so the same comment gets
// the same answer each time, which is what the cache assumes.
async function askOllama({ name, model, text, signal, url = process.env.OLLAMA_URL || 'http://127.0.0.1:11434', post = axios.post }) {
    if (signal && signal.aborted) throw abortError();
    const prompt = `Classify the overall sentiment of this visitor comment as positive, negative or neutral. Answer in JSON with one field, sentiment. Text: "${text}"`;
    try {
        const body = { model, prompt, stream: false, format: ANSWER_FORMAT, options: { temperature: 0 } };
        const response = await post(url + '/api/generate', body, { signal, timeout: TIMEOUT_MS });
        if (signal && signal.aborted) throw abortError();
        const word = readAnswer(response && response.data);
        if (word) return word;
    } catch (error) {
        throw unavailable(name, error, signal);
    }
    const out = new Error(`${name} did not answer with one of the words positive, negative or neutral`);
    out.name = 'ModelUnreadable';
    throw out;
}

// Every comment of one run. items: { text, normalizedText }; cached: a Map of normalizedText to { sentiment };
// classify(text) gives one word or throws; stillOn() is read before and after each comment, so switching the model
// modes off on the AI Settings page stops a running analysis and drops an answer that comes back after it.
// Returns the answers so far (byText), the new answers to cache (fresh), and why it stopped early, if it did.
async function analyseAll({ items, cached = new Map(), classify, signal, stillOn = () => true }) {
    const byText = new Map();
    const fresh = [];
    for (const item of items) {
        if (signal && signal.aborted) throw abortError();
        if (!stillOn()) return { byText, fresh, switchedOff: true };
        // a cached answer that is not one of the three words is asked again instead of being used
        const hit = cached.get(item.normalizedText);
        if (hit && WORDS.includes(hit.sentiment)) {
            byText.set(item.normalizedText, hit.sentiment);
            continue;
        }
        let sentiment;
        try {
            sentiment = await classify(item.text);
        } catch (error) {
            if ((signal && signal.aborted) || error.name === 'AbortError') throw abortError();
            return { byText, fresh, failure: error.message || 'the model failed' };
        }
        if (!WORDS.includes(sentiment)) return { byText, fresh, failure: 'the analysis gave an answer that is not positive, negative or neutral' };
        if (!stillOn()) return { byText, fresh, switchedOff: true };
        byText.set(item.normalizedText, sentiment);
        fresh.push({ text: item.text, sentiment });
    }
    return { byText, fresh };
}

// The page's error text when a run stopped at a failed model call
function failureText(failure, done, total) {
    return `${failure}. The analysis stopped after ${done} of ${total} comments and shows no result, so a failed call or an answer that could not be read is not counted as a neutral comment. Check that the model is running and try again, or choose Rule Based Analysis.`;
}

module.exports = { TIMEOUT_MS, WORDS, ANSWER_FORMAT, readAnswer, unavailable, askOllama, analyseAll, failureText };
// <Jun Kai end>
