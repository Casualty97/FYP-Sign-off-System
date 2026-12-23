// Owner: Role 3, Jun Kai.
// Unit tests for the limit on the thank you emails to visitors (backend/features/email/visitorLimit.js), through the real
// email service. The mail library, the saved mail settings and the clock are stand ins: nothing is ever sent and no
// settings file is opened. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-visitor-mail-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
paths.dataFile = (name) => path.join(HOME, name);
paths.UPLOADS = path.join(HOME, 'uploads');

const standIn = (name, exports) => {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const account = { provider: 'gmail', senderEmail: 'kiosk@example.invalid', gmail: { user: 'kiosk@example.invalid', pass: 'made up' } };
standIn('../../backend/features/email/configStore', {
    getEmailConfig: () => account, getSafeEmailConfig: () => account, saveEmailConfig() {}, emailConfigProblem: () => null
});
let mails = []; // what the mail account was handed
let transports = 0;
const goesOut = async (mail) => ({ messageId: 'made-up', accepted: [mail.to] });
let mailServer = goesOut;
standIn('nodemailer', {
    createTransport() {
        transports++;
        return { verify: async () => true, sendMail: (mail) => { mails.push(mail); return mailServer(mail); } };
    }
});

let clock = 0; // milliseconds, what performance.now() answers
performance.now = () => clock;
test.after(() => { delete performance.now; });
let said = []; // every console line as [level, text]
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = (...parts) => said.push([level, parts.join(' ')]);

const traceContext = require('../../backend/core/traceContext');
const { detectLogs } = require('../../backend/features/aiops/detectors');
const email = require('../../backend/features/email/service');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const MAX = 300;

// two hours later every place is free again, so no test sees the emails of the one before it
test.beforeEach(() => { clock += 2 * HOUR; mails = []; said = []; mailServer = goesOut; });

const visitor = (n) => email.sendThankYouEmail(`Visitor ${n}`, `visitor${n}@example.invalid`, null, 'I pledge to bring my own bottle.');
async function fill(count = MAX) {
    for (let n = 1; n <= count; n++) assert.equal((await visitor(n)).success, true, `email ${n} goes out`);
}
const limitLines = () => said.filter(([, text]) => /own limit/.test(text));

test('300 visitor emails go out in 60 minutes, and the next one is not sent and says why', async () => {
    await fill();
    const stopped = await visitor(301);
    assert.equal(transports, 1, 'the emails went to the stand in of the mail library');
    assert.equal(mails.length, MAX, 'emails handed to the mail account');
    assert.equal(stopped.success, false);
    assert.match(stopped.error, /own limit/);
});

test('a place comes free 60 minutes after its email was started, one by one', async () => {
    const first = clock;
    for (let n = 1; n <= MAX; n++) { await visitor(n); clock += SECOND; }
    clock = first + HOUR - 1;
    assert.equal((await visitor(301)).success, false, 'just before the 60 minutes are over');
    assert.match(limitLines()[0][1], /can go out in about 1 minute\./);
    clock = first + HOUR;
    assert.equal((await visitor(302)).success, true, 'the place of the first email is free');
    assert.equal((await visitor(303)).success, false, 'the place of the second email is not free yet');
    assert.equal(mails.length, MAX + 1);
});

test('emails started at the same moment cannot share a place', async () => {
    mailServer = (mail) => new Promise((resolve) => setImmediate(() => resolve(goesOut(mail))));
    const results = await Promise.all(Array.from({ length: MAX + 100 }, (_, n) => visitor(n)));
    assert.equal(mails.length, MAX);
    assert.equal(results.filter((result) => result.success).length, MAX);
});

test('an email that failed counts too, because a send that timed out may still have gone out', async () => {
    mailServer = async () => { throw new Error('Connection timed out'); };
    for (let n = 1; n <= MAX; n++) assert.equal((await visitor(n)).error, 'Connection timed out');
    mailServer = goesOut;
    assert.match((await visitor(301)).error, /own limit/);
    assert.equal(mails.length, MAX);
});

test('the preview of the Email page takes no place and is never stopped', async () => {
    const preview = async () => {
        let message = null;
        const keep = { sendMail: async (options) => { message = options; return { messageId: 'preview', accepted: [options.to] }; } };
        await email.sendThankYouEmail('Alex', 'visitor@example.invalid', null, 'I pledge to refill.', { previewTransport: keep });
        return message;
    };
    for (let i = 0; i < 5; i++) assert.ok(await preview());
    await fill();
    assert.equal((await visitor(301)).success, false);
    const message = await preview();
    assert.match(message && message.html, /Alex/, 'the preview still shows the email while visitor emails are stopped');
    assert.equal(mails.length, MAX, 'a preview is never handed to the mail account');
});

test('emails to admins take no place and still go out while visitor emails are stopped', async () => {
    const toAdmins = async () => [
        await email.sendAdminMail({ to: 'admin@example.invalid', subject: 'Fault', text: 'x', html: 'x' }),
        await email.sendLostFoundAlertEmail({ id: 7, item: 'Umbrella' }),
        await email.testEmailService('admin@example.invalid')
    ].map((result) => result.success);
    assert.deepEqual(await toAdmins(), [true, true, true]);
    await fill();
    assert.equal((await visitor(301)).success, false);
    assert.deepEqual(await toAdmins(), [true, true, true]);
    assert.equal(mails.length, MAX + 6);
});

test('three hours of a flood: never more than 300 in any 60 minutes, and one console line an hour', async () => {
    const sentAt = [];
    let stopped = 0;
    for (const start = clock; clock < start + 3 * HOUR; clock += 2 * SECOND) {
        if ((await visitor(clock)).success) sentAt.push(clock); else stopped++;
    }
    assert.ok(stopped > 4000, `${stopped} emails were stopped`);
    for (let i = MAX; i < sentAt.length; i++) assert.ok(sentAt[i] - sentAt[i - MAX] >= HOUR, `email ${i} came too early`);
    assert.equal(sentAt.length, 3 * MAX);
    const lines = limitLines();
    assert.deepEqual(lines.map(([level]) => level), ['log', 'log', 'log'], 'not a warning, so it opens no incident of its own');
    assert.match(lines[0][1], /300 .* 60 minutes/);
    assert.match(lines[0][1], /about 50 minutes/, 'when the next email can go out');
});

test('a sign off whose email was stopped still gets the start and the failed end of its email in its trace', async () => {
    await fill();
    const steps = [];
    await traceContext.runWith({ mark: (step, detail) => steps.push([step, detail]) }, () => visitor(301));
    assert.deepEqual(steps, [['email_start', undefined], ['email_done', { success: false }]]);
});

test('an incident about stopped emails names the limit of the kiosk and not the mail account', async () => {
    await fill();
    const line = `❌ Thank-you email failed: ${(await visitor(301)).error}`; // how the sign off route logs a failed email
    const now = Date.parse('2026-12-23T10:00:00Z');
    const events = Array.from({ length: 12 }, (_, i) => ({ at: new Date(now - i * 10 * SECOND).toISOString(), level: 'error', process: 'server', message: line }));
    const found = detectLogs({ events, now, sensitivity: 3, known: [], historyHours: 100 }).anomalies;
    assert.deepEqual(found.map((anomaly) => anomaly.kind).sort(), ['burst', 'new']);
    for (const { title, explanation } of found) {
        assert.match(explanation, /The kiosk reached its own limit for visitor emails/);
        assert.doesNotMatch(`${title} ${explanation}`, /smtp|account|login|password|provider|gmail|outlook/i);
    }
    assert.match(found.find((anomaly) => anomaly.kind === 'new').title, /own limit/, 'the title keeps the reason although it is cut');
});
// <Jun Kai end>
