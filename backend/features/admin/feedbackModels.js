// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The model modes of Feedback Reports (LocalGPT, Qwen, Gemma through Ollama, and Xenova AI). Each comment used to be
// counted as "neutral" when its model call failed, and a call had no time limit, so a stopped or hanging model gave a
// wrong result instead of an error. Now a call that fails or takes too long stops the whole analysis with a message
// that names the model, and a failure is never counted or cached as an answer.
const axios = require('axios');

const TIMEOUT_MS = 60 * 1000; // the first call also loads the model, which can take a while on a CPU

function abortError() {
    const error = new Error('Feedback analysis was cancelled');
    error.name = 'AbortError';
    return error;
}

const WORDS = ['positive', 'negative', 'neutral'];
const NOT = ['not', 'no', 'neither', 'nor', 'never', 'isn', 'isnt'];

// The model's reply as one of the three words, or null when it is not readable. A reply that starts with one of the
// words gives that word, as the prompt asks, because a small model can keep writing after it, unless another of the
// words or a negation comes within the next three words: then the model repeated the choices ("positive, negative, or
// neutral") or hedged ("positive or negative"). Any other reply is read only when it holds exactly one of the words
// and no negation ("not positive"). Case, quotes and a full stop do not matter. A reply that cannot be read stops the
// run like a failed call, so it is never counted as a neutral comment.
function wordOf(reply) {
    const tokens = String(reply || '').toLowerCase().match(/[a-z]+/g) || [];
    if (WORDS.includes(tokens[0])) return tokens.slice(1, 4).some((t) => WORDS.includes(t) || NOT.includes(t)) ? null : tokens[0];
    const found = [...new Set(tokens.filter((t) => WORDS.includes(t)))];
    if (found.length !== 1 || tokens.some((t) => NOT.includes(t))) return null;
    return found[0];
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

// One comment to one Ollama model; post is axios.post (a fake in the tests)
async function askOllama({ name, model, text, signal, url = process.env.OLLAMA_URL || 'http://127.0.0.1:11434', post = axios.post }) {
    if (signal && signal.aborted) throw abortError();
    const prompt = `Reply ONLY with one word: positive, negative, or neutral. Text: "${text}" `;
    try {
        const response = await post(url + '/api/generate', { model, prompt, stream: false }, { signal, timeout: TIMEOUT_MS });
        if (signal && signal.aborted) throw abortError();
        const word = wordOf(response && response.data && response.data.response);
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
        const hit = cached.get(item.normalizedText);
        if (hit) {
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

module.exports = { TIMEOUT_MS, WORDS, wordOf, unavailable, askOllama, analyseAll, failureText };
// <Jun Kai end>
