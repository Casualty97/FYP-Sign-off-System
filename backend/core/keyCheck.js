// <Jun Kai start>
// Start checks of the email encryption key and the database login. They only warn: both servers start and save as
// before, because a test copy or CI runs with no key on purpose.
const auth = require('./auth');
const keyRotation = require('./keyRotation');
const { untilAnswered } = require('./untilAnswered');

const SAMPLE_SIZE = 20;
const SAMPLE_EVERY_MS = 10 * 60 * 1000;
const SAMPLE_TIMEOUT_MS = 5000;
const START_SAMPLE_DELAY_MS = 15 * 1000; // MySQL may still be starting when the servers start

// problems with the key itself, shown in the terminal and on the System Health database card
function keyProblems(env = process.env, rotationUnfinished = keyRotation.unfinished) {
    const problems = [];
    const key = env.ENCRYPTION_KEY;
    if (!key) problems.push('ENCRYPTION_KEY is not set in backend/.env, so visitor emails are encrypted with the public development key built into the code.');
    // auth.js uses the first 64 characters as hex, so a longer key that starts right still works
    else if (!/^[0-9a-f]{64}$/i.test(key.slice(0, 64))) problems.push('ENCRYPTION_KEY in backend/.env does not start with 64 hex characters (0 to 9, a to f), so visitor emails cannot be encrypted or opened.');
    if (rotationUnfinished()) problems.push(keyRotation.MESSAGE);
    return problems;
}

// terminal only: on the real kiosk this is the setup today, so a permanent card line would only be noise
function loginProblem(env = process.env) {
    return env.DB_PASSWORD ? null : 'DB_PASSWORD is not set in backend/.env, so the database password is the built-in one from backend/core/db.js, which anyone with the code can read.';
}

function defaultAll(sql, params) {
    const db = require('./db');
    return new Promise((resolve, reject) => db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));
}

// Tries the current key on the newest stored emails. No rows or no database answer is 'unknown', never a pass:
// an empty result does not show that the key fits.
async function sampleOpens({ all = defaultAll, decrypt = auth.tryDecryptEmail, size = SAMPLE_SIZE, timeoutMs = SAMPLE_TIMEOUT_MS } = {}) {
    let rows;
    let timer;
    try {
        const asked = all(`SELECT email_encrypted FROM users WHERE email_encrypted IS NOT NULL AND email_encrypted <> '' ORDER BY id DESC LIMIT ${Number(size)}`, []);
        rows = await Promise.race([
            asked,
            new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT', asked })), timeoutMs); })
        ]);
    } catch (error) {
        return { state: 'unknown', checked: 0, opened: 0, error };
    } finally {
        clearTimeout(timer);
    }
    if (!Array.isArray(rows) || !rows.length) return { state: 'unknown', checked: 0, opened: 0 };
    const opened = rows.filter((row) => decrypt(row.email_encrypted) !== null).length;
    return { state: opened === rows.length ? 'all' : opened ? 'some' : 'none', checked: rows.length, opened };
}

function sampleMessage(result) {
    if (!result) return null;
    if (result.state === 'none') return `None of the ${result.checked} newest stored visitor emails open with the current ENCRYPTION_KEY, so the key was probably changed. Their emails cannot be shown, exported or found by a visitor lookup until the old key is back in backend/.env.`;
    if (result.state === 'some') return `${result.checked - result.opened} of the ${result.checked} newest stored visitor emails do not open with the current ENCRYPTION_KEY. Check whether the key in backend/.env was changed.`;
    return null;
}

let cached = null;

// the warnings for the System Health database card, one line each; the email sample is taken again at most every 10 minutes
async function cardLines({ now = Date.now(), env = process.env, sample = sampleOpens } = {}) {
    if (!cached || now - cached.at >= SAMPLE_EVERY_MS) cached = { at: now, result: await sample() };
    return keyProblems(env).concat(sampleMessage(cached.result) || []);
}

// the same as one text
async function cardHint(options) {
    const lines = await cardLines(options);
    return lines.length ? lines.join(' ') : undefined;
}

function warnAtStart({ env = process.env, warn = console.warn, sample = sampleOpens, delayMs = START_SAMPLE_DELAY_MS } = {}) {
    for (const line of keyProblems(env)) warn(`⚠️  ${line}`);
    const login = loginProblem(env);
    if (login) warn(`⚠️  ${login}`);
    const timer = setTimeout(untilAnswered(async () => {
        const result = await sample();
        const line = sampleMessage(result);
        if (line) warn(`⚠️  ${line}`);
        return result.error;
    }), delayMs);
    if (timer.unref) timer.unref();
    return timer;
}

const resetCache = () => { cached = null; };

module.exports = { keyProblems, loginProblem, sampleOpens, sampleMessage, cardLines, cardHint, warnAtStart, resetCache, SAMPLE_SIZE };
// <Jun Kai end>
