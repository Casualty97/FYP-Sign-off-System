// Owner: Role 3, Jun Kai.
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert');

// auth.js loads db.js, which connects at once; a stand-in keeps this test away from every database
const dbPath = require.resolve('../../backend/core/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {} };
const auth = require('../../backend/core/auth');
const keyRotation = require('../../backend/core/keyRotation');
const keyCheck = require('../../backend/core/keyCheck');

const GOOD = 'ab'.repeat(32);
const never = () => false;

test('the key setting: missing, not hex, longer but fine, and a rotation that stopped half way', () => {
    assert.match(keyCheck.keyProblems({}, never).join(' '), /ENCRYPTION_KEY is not set .*public development key/);
    assert.match(keyCheck.keyProblems({ ENCRYPTION_KEY: 'zz'.repeat(32) }, never).join(' '), /does not start with 64 hex characters/);
    assert.match(keyCheck.keyProblems({ ENCRYPTION_KEY: GOOD.slice(0, 40) }, never).join(' '), /does not start with 64 hex characters/, 'too short');
    assert.deepEqual(keyCheck.keyProblems({ ENCRYPTION_KEY: GOOD }, never), []);
    assert.deepEqual(keyCheck.keyProblems({ ENCRYPTION_KEY: GOOD + 'extra text' }, never), [], 'auth.js only uses the first 64 characters');
    assert.deepEqual(keyCheck.keyProblems({ ENCRYPTION_KEY: GOOD }, () => true), [keyRotation.MESSAGE]);
});

test('no line ever holds the key value itself', () => {
    const odd = 'q'.repeat(70);
    const lines = keyCheck.keyProblems({ ENCRYPTION_KEY: odd }, () => true).concat(keyCheck.loginProblem({}));
    for (const line of lines) assert.ok(!line.includes(odd.slice(0, 10)), line);
});

test('the built-in database login is named only when DB_PASSWORD is missing', () => {
    assert.match(keyCheck.loginProblem({}), /DB_PASSWORD is not set/);
    assert.equal(keyCheck.loginProblem({ DB_PASSWORD: 'x' }), null);
});

const rowsOf = (values) => async () => values.map((email_encrypted) => ({ email_encrypted }));

test('the email sample: all, some, none, and unknown when there is nothing to try', async () => {
    const opens = (value) => (value.startsWith('ok') ? 'a@b.c' : null);
    assert.deepEqual(await keyCheck.sampleOpens({ all: rowsOf(['ok1', 'ok2']), decrypt: opens }), { state: 'all', checked: 2, opened: 2 });
    assert.deepEqual(await keyCheck.sampleOpens({ all: rowsOf(['ok1', 'bad', 'bad']), decrypt: opens }), { state: 'some', checked: 3, opened: 1 });
    assert.deepEqual(await keyCheck.sampleOpens({ all: rowsOf(['bad', 'bad']), decrypt: opens }), { state: 'none', checked: 2, opened: 0 });
    // no stored email, no database and a database that does not answer never count as a pass
    assert.equal((await keyCheck.sampleOpens({ all: rowsOf([]), decrypt: opens })).state, 'unknown');
    assert.equal((await keyCheck.sampleOpens({ all: async () => { throw new Error('ECONNREFUSED'); }, decrypt: opens })).state, 'unknown');
    assert.equal((await keyCheck.sampleOpens({ all: () => new Promise(() => {}), decrypt: opens, timeoutMs: 20 })).state, 'unknown');
});

test('the sample asks for the newest stored emails only, at most 20', async () => {
    let asked = '';
    await keyCheck.sampleOpens({ all: async (sql) => { asked = sql; return []; }, decrypt: () => null });
    assert.match(asked, /FROM users WHERE email_encrypted IS NOT NULL AND email_encrypted <> '' ORDER BY id DESC LIMIT 20$/);
});

test('with the real decrypt: an email saved with this key opens, one saved with another key does not', async () => {
    const mine = auth.encryptEmail('visitor@example.com');
    const [iv, tag, data] = mine.split(':');
    const otherKey = iv + ':' + tag + ':' + (data[0] === 'a' ? 'b' : 'a') + data.slice(1); // the auth tag no longer fits
    assert.deepEqual(await keyCheck.sampleOpens({ all: rowsOf([mine]) }), { state: 'all', checked: 1, opened: 1 });
    assert.deepEqual(await keyCheck.sampleOpens({ all: rowsOf([otherKey, otherKey]) }), { state: 'none', checked: 2, opened: 0 });
});

test('the sample wording: counts for none and some, nothing for all and unknown', () => {
    assert.match(keyCheck.sampleMessage({ state: 'none', checked: 20, opened: 0 }), /^None of the 20 newest stored visitor emails open with the current ENCRYPTION_KEY/);
    assert.match(keyCheck.sampleMessage({ state: 'some', checked: 20, opened: 17 }), /^3 of the 20 newest stored visitor emails do not open/);
    assert.equal(keyCheck.sampleMessage({ state: 'all', checked: 20, opened: 20 }), null);
    assert.equal(keyCheck.sampleMessage({ state: 'unknown', checked: 0, opened: 0 }), null);
    assert.equal(keyCheck.sampleMessage(null), null);
});

test('the card line takes the sample again only after 10 minutes', async () => {
    keyCheck.resetCache();
    let samples = 0;
    const sample = async () => { samples++; return { state: 'none', checked: 5, opened: 0 }; };
    const env = { ENCRYPTION_KEY: GOOD };
    const first = await keyCheck.cardHint({ now: 0, env, sample });
    assert.match(first, /^None of the 5 newest/);
    await keyCheck.cardHint({ now: 9 * 60 * 1000, env, sample });
    assert.equal(samples, 1);
    await keyCheck.cardHint({ now: 10 * 60 * 1000, env, sample });
    assert.equal(samples, 2);
    keyCheck.resetCache();
    assert.equal(await keyCheck.cardHint({ now: 0, env, sample: async () => ({ state: 'unknown', checked: 0, opened: 0 }) }), undefined, 'a good key and nothing to try: no line');
    keyCheck.resetCache();
});

test('the System Health database card shows the development key line, and its status stays the database\'s own', async () => {
    require.cache[dbPath].exports.get = (sql, params, cb) => cb(null, { version: '8.4.0', name: 'test_db' });
    const hadKey = process.env.ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY;
    keyCheck.resetCache();
    try {
        const checks = require('../../backend/features/health/checks');
        const card = await checks.checkDatabase();
        assert.equal(card.status, 'ok', 'the incident engine still reads it as "the database answers"');
        assert.match(card.detail.warnings[0], /^ENCRYPTION_KEY is not set/);
        assert.equal(card.detail.hint, undefined, 'the page shows it as a warning, not as a line of the small text');
        assert.equal('warnings' in (await checks.checkDatabase({ keySample: false })).detail, false, 'a caller that only wants the time gets no warnings');
        assert.ok(!card.summary.includes('ENCRYPTION_KEY'), 'the line stays out of the summary');
        // a look at the key that fails is no fault of the database, and there is nothing to warn of
        const realLines = keyCheck.cardLines;
        keyCheck.cardLines = async () => { throw new Error('the look at the key failed'); };
        try {
            const other = await checks.checkDatabase();
            assert.deepEqual([other.status, other.detail.warnings], ['ok', undefined]);
        } finally {
            keyCheck.cardLines = realLines;
        }
        assert.ok(!/DB_PASSWORD/.test(card.detail.warnings.join(' ')), 'the database password is a terminal line only');
    } finally {
        if (hadKey !== undefined) process.env.ENCRYPTION_KEY = hadKey;
        delete require.cache[dbPath].exports.get;
        keyCheck.resetCache();
    }
});

test('at start: the key and login lines at once, the email sample a little later', async () => {
    const said = [];
    let resolveSample;
    const sampled = new Promise((resolve) => { resolveSample = resolve; });
    const timer = keyCheck.warnAtStart({
        env: {},
        warn: (line) => said.push(line),
        delayMs: 0,
        sample: async () => { setImmediate(resolveSample); return { state: 'some', checked: 4, opened: 1 }; }
    });
    assert.equal(said.length, 2, 'the development key and the database login, before the sample runs');
    assert.match(said[0], /ENCRYPTION_KEY is not set/);
    assert.match(said[1], /DB_PASSWORD is not set/);
    // the start timer is unref'd so it never keeps a server process alive; this ref'd timer keeps the test alive instead
    const keepAlive = setTimeout(() => {}, 5000);
    await sampled;
    clearTimeout(keepAlive);
    clearTimeout(timer);
    assert.equal(said.length, 3);
    assert.match(said[2], /3 of the 4 newest stored visitor emails do not open/);

    const quiet = [];
    keyCheck.warnAtStart({ env: { ENCRYPTION_KEY: GOOD, DB_PASSWORD: 'x' }, warn: (line) => quiet.push(line), delayMs: 0, sample: async () => ({ state: 'all', checked: 4, opened: 4 }) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(quiet, [], 'a good setup prints nothing');
});
// <Jun Kai end>
