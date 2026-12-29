// Owner: Role 3, Jun Kai.
// Why the email of a sign off did not go out: the word from the error of a real try against a made up mail server on this PC
// (backend/features/email/mailWhy.js), its own write and read (trace/emailWhy.js, trace/traceStore.js), and the sentences of the two
// parts of the page. Nothing leaves the PC. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const nodemailer = require('nodemailer');
const mailWhy = require('../../backend/features/email/mailWhy');
const emailWhy = require('../../backend/features/trace/emailWhy');
const { emailNow } = require('../../backend/features/trace/signOffNow');
const { SAID } = mailWhy, VISITOR = 'siti.visitor@example.invalid';

// how: at which point the made up server says no, says nothing any more or hangs up. half: after a part of the email
function serverWith(how) {
    const text = { login: '535 5.7.8 not you', loginLater: '454 4.7.0 not now', wrongWay: '504 5.5.4 other way' }[how];
    return new Promise((up) => {
        const server = net.createServer((c) => {
            let inText = false, got = '';
            c.on('error', () => {});
            if (how === 'dumb') return;
            c.write('220 test\r\n');
            c.on('data', (part) => {
                got += part.toString('latin1');
                if (inText) {
                    if (how === 'cutText') return; // it took the email and reads no more
                    if (how === 'half' && got.length > 1500) return void c.destroy();
                    if (!got.endsWith('\r\n.\r\n')) return;
                    got = ''; inText = false;
                    if (how === 'lost') c.destroy();
                    else if (how === 'cutBig') c.end('552 5.2.3 too big');
                    else if (how !== 'noAnswer') c.write({ ok: '250 ok', tooBig: `552 5.2.3 too big for <${VISITOR}>`, notNow: '451 4.3.0 later', day: '550 5.4.5 Daily user sending limit exceeded' }[how] + '\r\n');
                    return;
                }
                for (let i = got.indexOf('\r\n'); i >= 0; i = got.indexOf('\r\n')) {
                    const line = got.slice(0, i);
                    got = got.slice(i + 2);
                    if (/^EHLO/.test(line)) c.write('250-test\r\n250 AUTH PLAIN\r\n');
                    else if (/^AUTH/.test(line)) c.write((text || '235 ok') + '\r\n');
                    else if (/^MAIL/.test(line)) { if (how === 'gone') return void c.destroy(); if (how === 'cutMail') return void c.end('550 5.7.1 blocked'); c.write((how === 'sender' ? '550 5.1.8 bad sender' : '250 ok') + '\r\n'); }
                    else if (/^RCPT/.test(line)) c.write(({ address: `550 5.1.1 <${VISITOR}> unknown`, full: `452 4.2.2 <${VISITOR}> full`, policy: '550 5.7.1 not from you' }[how] || '250 ok') + '\r\n');
                    else if (/^DATA/.test(line)) { if (how === 'silent') return; if (how === 'hangsUp') return void c.destroy(); c.write('354 go\r\n'); inText = true; }
                    else if (/^QUIT/.test(line)) c.end('221 bye\r\n');
                }
            });
        });
        server.listen(0, '127.0.0.1', () => up(server));
    });
}
const SMALL = 'x'.repeat(200), LARGE = (`${'y'.repeat(70)}\n`).repeat(40000); // a small email fits into the buffers of the library as a whole
async function tryAt(how, { text = SMALL, to = VISITOR, wait = 400, signal } = {}) {
    const server = how === 'nobody' ? null : await serverWith(how), stages = {};
    const free = server ? server.address().port : await new Promise((done) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
    const transporter = mailWhy.watch(nodemailer.createTransport({ host: '127.0.0.1', port: free, secure: false, ignoreTLS: true, greetingTimeout: wait, socketTimeout: wait, auth: { user: 'kiosk', pass: 'x' } }));
    try {
        await transporter.sendMail({ from: 'kiosk@example.invalid', to, subject: 'Thank you', text, stages, signal: signal && AbortSignal.timeout(signal) });
        return { why: 'sent', stages };
    } catch (error) { return { why: mailWhy.whyOf(error, stages), stages }; } finally { transporter.close(); server?.close(); }
}

test('each way a try can end has its own word, for a small and for a large email', async () => {
    const WANT = {
        ok: 'sent', nobody: 'unreachable', dumb: 'unreachable', login: 'refused', loginLater: 'later', wrongWay: 'login', sender: 'no', address: 'address', full: 'later', policy: 'no',
        gone: 'lost', hangsUp: 'lost', silent: 'slow', tooBig: 'no', notNow: 'later', day: 'day', lost: 'unsure', noAnswer: 'unsure'
    };
    for (const text of [SMALL, LARGE]) for (const [how, want] of Object.entries(WANT)) assert.equal((await tryAt(how, { text })).why, want, `${how} ${text.length}`);
    // 12 MB: what fits into the buffers of the system as a whole counts as handed over, and on some machines these hold several MB
    assert.equal((await tryAt('half', { text: LARGE.repeat(4), wait: 4000 })).why, 'lost', 'only a part of the email had arrived');
});

test('the whole email was handed over only when the server had agreed to take it: else it surely did not go out', async () => {
    for (const text of [SMALL, LARGE]) for (const [how, whole] of [['gone', false], ['address', false], ['silent', false], ['hangsUp', false], ['lost', true], ['noAnswer', true], ['tooBig', true], ['ok', true]]) assert.equal(Boolean((await tryAt(how, { text })).stages.whole), whole, `${how} ${text.length}`);
});

test('a try that the kiosk stops is too slow, and not known when the server had the whole email by then', async () => {
    assert.deepEqual([(await tryAt('silent', { wait: 5000, signal: 150 })).why, (await tryAt('dumb', { wait: 5000, signal: 150 })).why, (await tryAt('noAnswer', { wait: 5000, signal: 150 })).why], ['slow', 'slow', 'unsure']);
});

test('a server that hangs up after its answer has not refused the login once that had worked', async () => {
    for (const text of [SMALL, LARGE]) assert.deepEqual([(await tryAt('cutMail', { text })).why, (await tryAt('cutBig', { text })).why], ['no', 'no']);
    const broken = [{ code: 'ESOCKET', originalCode: 'ERR_SSL_BAD_RECORD_TYPE' }, { code: 'EPROTOCOL' }];
    for (const error of broken) assert.deepEqual([mailWhy.whyOf(error, {}), mailWhy.whyOf(error, { begun: true }), mailWhy.whyOf(error, { begun: true, whole: true })], ['login', 'lost', 'unsure'], error.code);
});

test('a small email is read to its end by the kiosk before the server has it, so nothing says that the server had it', async () => {
    assert.equal((await tryAt('cutText')).why, 'unsure');
    assert.equal(mailWhy.said('unsure'), 'The whole email was on its way, but the answer of the mail server did not come.');
});

test('an address that is none is found without a word of the mail server', async () => {
    assert.equal((await tryAt('ok', { to: 'not an address' })).why, 'own');
});

test('no text of an error becomes a word, and only words of the list are kept or shown', () => {
    const texts = [`550 5.1.1 <${VISITOR}> unknown`, `Can't send mail - all recipients were rejected: 550 5.1.1 <${VISITOR}>`, VISITOR, 'constructor', '__proto__', 'toString', 'refused ', 'REFUSED', '', null, undefined, 7, {}, ['refused']];
    for (const message of texts) for (const code of [undefined, 'EENVELOPE', 'EMESSAGE', 'EAUTH', 'ECONNECTION', 'EABORT', 'ESTREAM', VISITOR]) for (const responseCode of [undefined, 250, 421, 451, 535, 550, 554]) for (const stages of [undefined, {}, { begun: true }, { begun: true, whole: true }]) {
        const why = mailWhy.whyOf({ message, code, responseCode }, stages);
        assert.ok(why === null || mailWhy.WORDS.includes(why), String(why));
        assert.doesNotMatch(`${mailWhy.said(why)} ${mailWhy.next(why)}`, /siti|example/);
    }
    for (const text of texts) assert.deepEqual([mailWhy.wordOf(text), mailWhy.said(text), mailWhy.next(text)], [null, null, null], String(text));
    for (const nothing of [null, undefined]) assert.equal(mailWhy.whyOf(nothing, { whole: true }), null);
    assert.equal(mailWhy.whyOf({ code: 'ENOENT', message: 'no photo' }, { begun: true }), null, 'why is not known: it is not said');
    for (const word of mailWhy.WORDS) assert.ok(word.length <= 12 && /^[A-Z][^.]+\.$/.test(mailWhy.said(word)), word); // VARCHAR(12), one sentence
});

test('"ends the same way" is only said when the server refused the address for good', () => {
    const at = (response) => mailWhy.whyOf({ code: 'EENVELOPE', command: 'RCPT TO', responseCode: Number(response.slice(0, 3)), message: `Can't send mail - all recipients were rejected: ${response}` }, { begun: true });
    for (const [response, want] of [['550 5.1.1 x', 'address'], ['550-5.1.1 x', 'address'], ['553 5.1.3 x', 'address'], ['450 4.1.1 x', 'later'], ['421 4.7.0 x', 'later'], ['550 5.1.8 sender', 'no'], ['550 5.1.7 sender', 'no'], ['550 5.1.0 sender', 'no'], ['550 5.1.20 two senders', 'no'], ['550 5.1.10 x', 'address'], ['550 5.7.1 policy', 'no'], ['550 x', 'no'], ['550 5.1.1 <daily-limit@example.invalid>: unknown', 'address'], ['550 5.7.1 daily.limit@example.invalid', 'no'], ['550 5.4.5 Daily user sending limit exceeded', 'day']]) assert.equal(at(response), want, response);
    for (const word of mailWhy.WORDS) assert.equal(/ends the same way/.test(mailWhy.next(word) || ''), ['address', 'own'].includes(word), word);
});

test('a login that is watched twice, one without plugins and an email without stages still go out', async () => {
    assert.deepEqual([mailWhy.watch({}), mailWhy.watch(null)], [{}, null]);
    const server = await serverWith('ok'), transporter = mailWhy.watch(nodemailer.createTransport({ host: '127.0.0.1', port: server.address().port, secure: false, ignoreTLS: true }));
    try { assert.match((await transporter.sendMail({ from: 'a@example.invalid', to: VISITOR, text: 'x' })).response, /^250/); } finally { transporter.close(); server.close(); }
    const calls = [], plugin = mailWhy.watch({ use: (step, run) => { calls.push([step, run]); } }) && calls[0][1];
    await new Promise((done) => { plugin({ data: { stages: {} }, message: {} }, done); }); // a library that has no such step: the email goes on
});

// ---- the write and the read of the word ----

const AT = new Date('2026-12-29T02:00:00.000Z'), KEY = { feedbackId: 7, receivedAt: AT };
test('only an email that did not go out has a word, and a new one without a word takes the old one away', async () => {
    const asked = [], keep = async (email, key = KEY) => { asked.length = 0; await emailWhy.keep(async (sql, params) => { asked.push([sql, params]); }, key, email); return asked.map(([, params]) => params); };
    assert.deepEqual(await keep({ state: 'failed', why: 'refused' }), [['refused', 7, AT]]);
    assert.deepEqual([asked[0][0], (asked[0][0].match(/\?/g) || []).length], [emailWhy.KEEP_SQL, 3]);
    assert.deepEqual(await keep({ state: 'failed' }), [[null, 7, AT]]);
    assert.deepEqual(await keep({ state: 'failed', why: `550 <${VISITOR}>` }), [[null, 7, AT]], 'never a text');
    assert.deepEqual(await keep({ state: 'none', why: 'off' }), [['off', 7, AT]]);
    for (const email of [{ state: 'none' }, { state: 'none', why: 'login' }]) assert.deepEqual(await keep(email), [[null, 7, AT]], 'the number can have been given to one whose emails were switched off');
    for (const email of [{ state: 'sent' }, { state: 'sent', why: 'refused' }, { state: 'queued' }, { state: null }]) assert.deepEqual(await keep(email), [], JSON.stringify(email));
    assert.deepEqual(await keep({ state: 'failed', why: 'refused' }, { feedbackId: null, receivedAt: AT }), []);
});

test('the word is read for one that failed only, and before the migration no word is known', async () => {
    const rows = [{ id: 1, email_state: 'failed' }, { id: 2, email_state: 'failed' }, { id: 3, email_state: 'none' }, { id: 4, email_state: 'none' }, { id: 5, email_state: 'sent' }, { id: 6, email_state: 'failed' }];
    const words = { 1: 'refused', 2: 'later on', 3: 'off', 4: 'refused', 5: 'refused' }, asked = [];
    const run = async (sql, params) => { asked.push(params[0]); return params[0].filter((id) => id in words).map((id) => ({ id, email_why: words[id] })); };
    assert.deepEqual([...await emailWhy.read(run, rows)], [[1, 'refused'], [2, null], [3, 'off'], [4, null], [6, null]]);
    assert.deepEqual(asked, [[1, 2, 3, 4, 6]]);
    assert.deepEqual([(await emailWhy.read(run, [rows[4]])).size, asked.length], [0, 1], 'nothing is asked for one that went out');
    const old = async () => { throw Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }); };
    assert.deepEqual([...await emailWhy.read(old, [rows[0]])], [[1, null]]);
    await assert.rejects(emailWhy.read(async () => { throw Object.assign(new Error('gone'), { code: 'PROTOCOL_CONNECTION_LOST' }); }, [rows[0]]), /gone/, 'a read that failed is not "not known"');
});

test('a write of the word that fails, hangs or finds no column holds up neither the row nor the state of the email', async (t) => {
    const db = require.resolve('../../backend/core/db'), had = require.cache[db], store = require.resolve('../../backend/features/trace/traceStore'), hadStore = require.cache[store], asked = [], warn = t.mock.method(console, 'warn', () => {});
    let word = async () => [{}];
    require.cache[db] = { id: db, filename: db, loaded: true, exports: { sidePool: () => ({ promise: () => ({ query: (sql, params) => { asked.push([/email_why/.test(sql) ? 'word' : sql.trim().slice(0, 6), params]); return /email_why/.test(sql) ? word() : Promise.resolve([{ affectedRows: 1 }]); } }) }) } };
    delete require.cache[store];
    try {
        const { store: write, tryAgain, unrecorded } = require('../../backend/features/trace/traceStore'), row = { feedbackId: 7, server: 'main', receivedAt: AT, outcome: 'saved', emailState: 'failed', emailMs: 9 };
        for (const now of [async () => [{}], () => new Promise(() => {}), async () => { throw Object.assign(new Error('x'), { code: 'ER_BAD_FIELD_ERROR' }); }, () => { throw new Error('at once'); }]) {
            word = now; asked.length = 0;
            assert.deepEqual([await write.addTrace({ ...row, emailWhy: 'address' }), await write.setEmail(KEY, { state: 'failed', ms: 9, why: 'later' })], [{ affectedRows: 1 }, { affectedRows: 1 }]);
            assert.deepEqual(asked.map(([kind, params]) => [kind, kind === 'word' && params[0]]), [['INSERT', false], ['word', 'address'], ['UPDATE', false], ['word', 'later']]);
        }
        asked.length = 0;
        await write.setEmail(KEY, { state: 'sent', ms: 9 });
        await write.addTrace({ ...row, emailState: 'queued', emailMs: null });
        assert.deepEqual(asked.map(([kind]) => kind), ['UPDATE', 'INSERT'], 'an email that went out costs no write more than before');
        // one that failed is tried again, so a number that is given again does not keep the reason of the sign off before. Not without the column
        for (const [code, more] of [['ER_LOCK_WAIT_TIMEOUT', [['word', null]]], ['ER_BAD_FIELD_ERROR', []]]) {
            word = async () => [{}]; for (let i = 0; i < 9; i += 1) await tryAgain();
            word = async () => { throw Object.assign(new Error('x'), { code }); }; asked.length = 0;
            await write.addTrace(row); await new Promise((done) => { setImmediate(done); });
            assert.deepEqual([asked.splice(0).length, unrecorded(0, Infinity)], [2, 0], 'the row itself is in');
            word = async () => [{}]; await tryAgain(); await tryAgain();
            assert.deepEqual(asked.map(([kind, params]) => [kind, params[0]]), more, code);
        }
        assert.match(warn.mock.calls.map((c) => c.arguments[0]).join(), /ER_BAD_FIELD_ERROR \(run npm run db:migrate\)/);
    } finally { if (had) require.cache[db] = had; else delete require.cache[db]; if (hadStore) require.cache[store] = hadStore; else delete require.cache[store]; }
});

// ---- the sentences ----

const T = AT.getTime(), MIN = 60000;
const now = (email, more = {}) => emailNow({ id: 9, now: T + 20 * MIN, saved: 'saved', outcome: 'saved', savedAt: T, record: { state: 'here', page: 'Feedback' }, systemAdmin: true, ...more, email: { state: 'failed', ms: 3000, sentAt: null, stored: true, ...email } });
test('the first part says why and what to do first, and never that it went out or did not when that is not known', () => {
    for (const why of mailWhy.WORDS.filter((word) => word !== 'off')) {
        const { key, ok, text, next, again } = now({ why }), sure = why !== 'unsure';
        assert.deepEqual([key, ok, again], [sure ? 'failed' : 'unsure', sure ? false : null, true], why);
        assert.equal(text, `${sure ? 'It did not go out' : 'It is not known whether it went out'}. ${mailWhy.said(why)} The try ended after 3.0 s.`);
        assert.equal(next, mailWhy.next(why, true));
        assert.equal(now({ why }, { record: { state: 'gone', why: '' } }).next, undefined, 'nothing to send again');
    }
    assert.match(now({ why: 'refused' }, { systemAdmin: false }).next, /ask a system admin/);
    assert.match(now({ why: 'refused', tried: T + 9 * MIN }).text, /^It did not go out at the first try\. The mail server refused the login\. .* Staff tried to send it at 10:09 am, but nothing confirmed that it went out\.$/);
    assert.deepEqual([now({ why: 'limit', ms: 0 }).text, now({ ms: 0 }).text, now({ ms: 0, whyUnread: true }).text], ['It did not go out. The limit of the kiosk for visitor emails was reached.', 'The kiosk held it back itself. Why is not recorded.', 'The kiosk held it back itself. Why could not be read.']);
    assert.deepEqual([now({}).text, now({ ms: 20 }).text], ['Nothing confirmed that it was sent. The try ended after 3.0 s.', 'Nothing confirmed that it was sent. The try ended after 20 ms. One that ends this soon can also be held back by the limit that the kiosk has for visitor emails.'], 'a sign off from before says what it said before');
    assert.equal(now({ ms: 20, whyUnread: true }).text, 'Nothing confirmed that it was sent. The try ended after 20 ms. Why could not be read.');
    assert.deepEqual([now({ state: 'none', ms: null, why: 'off' }).text, now({ why: 'refused', sentAt: T + 9 * MIN }).key], ['None was sent. Both visitor emails were switched off in Kiosk Settings.', 'later']);
});

test('the guide of a burst and the mail check have the same words', () => {
    for (const [word, text] of Object.entries(SAID)) assert.equal(mailWhy.said(word), `${text}.`);
    assert.deepEqual([mailWhy.holdOf({ message: 'Daily user sending limit exceeded', responseCode: 550 }), mailWhy.holdOf({ message: 'x', responseCode: 421 }), mailWhy.holdOf({ message: 'daily limit' })], ['day', 'hour', null]);
    assert.deepEqual(['Failed to send email: Can\'t send mail - all recipients were rejected: 550 5.1.1 x', 'Error details: Error: Can\'t send mail - none of the recipients is a valid address', 'x Can\'t send mail - all recipients were rejected: 550 5.1.1'].map(mailWhy.addressOf), ['address', 'own', null]);
});
// <Jun Kai end>
