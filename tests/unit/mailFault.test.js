// Owner: Role 3, Jun Kai.
// Unit tests for what a failed mail check means (backend/features/email/mailFault.js) and for the steps staff get for
// it (backend/features/aiops/playbooks.js). The real mail library talks to small mail servers on 127.0.0.1 that fail in
// one way each. No real mail server is asked and no email is sent. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const tls = require('node:tls');
const nodemailer = require('nodemailer');
const { mailFault, FAULTS } = require('../../backend/features/email/mailFault');
const { makeCert } = require('../../backend/core/httpsCert');
const playbooks = require('../../backend/features/aiops/playbooks');
const advisor = require('../../backend/features/aiops/advisor');

// a mail server that greets, says it can sign in, and gives `answer` to the sign in. greeting null: it says nothing
function mailServer(answer, { greeting = '220 test', secure = null } = {}) {
    const talk = (socket) => {
        socket.on('error', () => {});
        if (greeting === null) return;
        socket.write(`${greeting}\r\n`);
        socket.on('data', (data) => {
            const said = String(data);
            if (/^EHLO/i.test(said)) socket.write('250-test\r\n250 AUTH PLAIN\r\n');
            else if (/^AUTH/i.test(said)) socket.write(`${answer}\r\n`);
            else if (/^QUIT/i.test(said)) socket.end('221 bye\r\n');
        });
    };
    const server = secure ? tls.createServer(secure, talk) : net.createServer(talk);
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function failOn(options) {
    const transport = nodemailer.createTransport({ host: '127.0.0.1', secure: false, ignoreTLS: true, auth: { user: 'a', pass: 'b' }, connectionTimeout: 400, greetingTimeout: 400, socketTimeout: 400, dnsTimeout: 400, ...options });
    try { return await transport.verify().then(() => null, (error) => error); } finally { transport.close(); }
}
async function against(answer, options, more = {}) {
    const server = await mailServer(answer, options);
    try { return mailFault(await failOn({ port: server.address().port, ...more })); } finally { server.close(); }
}

test('each way a mail check fails gets its own answer from the real mail library', async () => {
    assert.equal(await against('535 5.7.8 Username and Password not accepted'), 'refused');
    assert.equal(await against('454 4.7.0 Too many login attempts, please try again later'), 'later');
    assert.equal(await against('', { greeting: '421 4.3.2 Service not available' }), 'later');
    assert.equal(await against('', { greeting: null }), 'unreachable', 'a server that never says a word');
    assert.equal(await against('504 5.7.4 Unrecognized authentication type'), 'other');
    assert.equal(await against('', {}, { secure: true, ignoreTLS: false }), 'other', 'the port answers, but not with a secure connection');
    const cert = makeCert({ addresses: ['127.0.0.1'] });
    assert.equal(await against('', { secure: { key: cert.key, cert: cert.cert } }, { secure: true, ignoreTLS: false }), 'certificate');
    // a port that nobody listens on: opened once to know that it is free
    const server = await mailServer(''), port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    assert.equal(mailFault(await failOn({ port })), 'unreachable');
});

test('a failure without a clear code is never called a refused password', () => {
    for (const error of [null, undefined, {}, new Error('Gmail config missing'), { code: 'EAUTH' }, { code: 'EAUTH', responseCode: 200 }, { code: 'EPROTOCOL' }]) assert.equal(mailFault(error), 'other');
    // numbers about the way of signing in or the connection, and a port that wants another kind of connection
    for (const responseCode of [432, 504, 530, 538]) assert.equal(mailFault({ code: 'EAUTH', responseCode }), 'other', String(responseCode));
    for (const responseCode of [534, 535]) assert.equal(mailFault({ code: 'EAUTH', responseCode }), 'refused', String(responseCode));
    assert.equal(mailFault({ code: 'ESOCKET', originalCode: 'ERR_SSL_WRONG_VERSION_NUMBER' }), 'other');
    // the words of an error are never read
    assert.equal(mailFault(Object.assign(new Error('535 password refused'), { code: 'ETIMEDOUT' })), 'unreachable');
    assert.equal(mailFault({ code: 'ESOCKET', originalCode: 'CERT_HAS_EXPIRED' }), 'certificate');
});

test('a code says whether the login failed or the email itself, and no code counts as the email', () => {
    const { failedHalf } = require('../../backend/features/email/mailFault'), LOGIN = ['EAUTH', 'ENOAUTH', 'ETLS', 'EPROTOCOL', 'EPROXY', 'ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT'];
    for (const code of LOGIN) assert.deepEqual([failedHalf({ code }), failedHalf({ code: 'ESTREAM', originalCode: 'CERT_HAS_EXPIRED' })], ['login', 'login'], code);
    for (const code of ['EENVELOPE', 'EMESSAGE', 'ESTREAM', 'EABORT', 'ENOENT', undefined]) assert.deepEqual([failedHalf({ code, responseCode: 552 }), failedHalf()], ['email', 'email'], code); });

test('a mail server that stays silent is a fault, not an account that is not set up', async (t) => {
    // checks.js loads db.js, which connects at once; a stand-in keeps this test away from every database
    const dbPath = require.resolve('../../backend/core/db');
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {} };
    const service = require('../../backend/features/email/service'), checks = require('../../backend/features/health/checks');
    t.mock.method(require('../../backend/features/email/state'), 'ofFile', () => 'set'); // an account is entered
    t.mock.method(service, 'checkEmailService', () => new Promise(() => {}));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const asked = checks.checkEmail(true);
    await Promise.resolve();
    t.mock.timers.tick(15000);
    const result = await asked;
    assert.deepEqual([result.status, result.summary, Boolean(result.detail.sender)], ['down', FAULTS.unreachable, true]);
});

const incident = (summary) => ({ detector: 'services', kind: 'down', subject: 'email', severity: 'warn', evidence: { summary } });
const texts = (help) => help.steps.map((s) => s.text).join('\n');

test('only a refused sign in asks for a new password, and every answer of the check has steps and advice of its own', () => {
    const seen = new Set(), said = new Set();
    for (const [fault, summary] of Object.entries(FAULTS)) {
        const all = texts(playbooks.helpFor(incident(summary), null));
        seen.add(all);
        said.add(advisor.ruleAdvice(incident(summary)).summary);
        assert.equal(/make a new \*\*App Password\*\*/.test(all), fault === 'refused', fault);
        assert.match(all, /not sent again by themselves/, fault);
        assert.match(all, /ask IT/i, fault);
        const plain = playbooks.helpFor(incident(summary), null).steps.filter((s) => !s.tell && !s.team).map((s) => s.text).join(' ');
        assert.doesNotMatch(plain, /App Password|port 465/, `${fault}: what only the owner of the account or IT can do is folded away`);
        assert.match(playbooks.helpFor(incident(summary), null).steps.find((s) => s.tell).text, /email may not arrive\. A sign off does not need it/, fault);
    }
    assert.deepEqual([seen.size, said.size], [5, 5]);
    assert.match(texts(playbooks.helpFor(incident(FAULTS.unreachable), null)), /nothing is known about the password/);
    // a sign in that was refused earlier in the incident: no list calls the password fine then, and shown advice follows the check
    for (const fault of ['unreachable', 'later', 'other']) {
        const after = incident(FAULTS[fault]); after.evidence.refused = true;
        assert.match(texts(playbooks.helpFor(after, null)), /the password may be wrong too/, fault);
        assert.doesNotMatch(texts(playbooks.helpFor(after, null)), /Leave the password|Do not make a new|Do not change/, fault);
        assert.doesNotMatch(texts(playbooks.helpFor(incident(FAULTS[fault]), null)), /may be wrong too/, fault);
        const saved = { source: 'rules', ...advisor.ruleAdvice(incident(FAULTS.refused)) };
        assert.equal(advisor.shownAdvice(saved, after).summary, advisor.ruleAdvice(after).summary, fault);
    }
    // incidents saved before the check told the failures apart
    assert.match(texts(playbooks.helpFor(incident(undefined), null)), /Check again/);
});
// <Jun Kai end>
