// Owner: Role 3, Jun Kai.
// Unit tests for the limits on the emails the open forms send (backend/features/email/visitorLimit.js), through the real
// email service. The mail library, the saved mail settings, the clock and the table of the sign offs are stand ins:
// nothing is ever sent, and no settings file and no database is opened. Run: npm run test:unit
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

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;
const DAY = 24 * HOUR;
const MAX = 450;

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

let clock = 0; // milliseconds, what performance.now() answers and what NOW() is in the table of the sign offs
performance.now = () => clock;
test.after(() => { delete performance.now; });
let rows = []; // the sign offs as { created, sent }
let answer = null; // a function that answers the count in place of the table
let slowness = () => 0; // how many rounds of the event loop an answer takes
const hoursIn = (sql, pattern) => { const found = pattern.exec(sql); return found ? Number(found[1]) * HOUR : Infinity; };
standIn('../../backend/core/db', {
    get(sql, params, callback) {
        if (answer) return answer(callback);
        // the hours come from the statement itself, so a wrong statement gives a wrong count, as in MySQL
        assert.match(sql, /^SELECT COUNT\(\*\) AS n FROM feedback\s+WHERE /);
        const createdIn = hoursIn(sql, /created_at >= NOW\(\) - INTERVAL (\d+) HOUR/);
        const past = hoursIn(sql, /email_sent_at BETWEEN NOW\(\) - INTERVAL (\d+) HOUR AND NOW\(\)/);
        const n = rows.filter((row) => row.created >= clock - createdIn && row.sent !== null && row.sent >= clock - past && (past === Infinity || row.sent <= clock)).length;
        let rounds = slowness();
        const reply = () => (rounds-- > 0 ? setImmediate(reply) : callback(null, { n }));
        setImmediate(reply);
    }
});
let said = []; // every console line as [level, text]
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = (...parts) => said.push([level, parts.join(' ')]);

const traceContext = require('../../backend/core/traceContext');
const email = require('../../backend/features/email/service');

let mark; // how the route marks a sign off after its email went out
// three days later every place is free again, so a test sees nothing of the one before it, like a server that just started
test.beforeEach(() => {
    clock += 3 * DAY; rows = []; mails = []; said = []; mailServer = goesOut; answer = null; slowness = () => 0;
    mark = (write) => write();
});

// one sign off: its row is saved, its email is sent, and its row is marked when the email went out
async function visitor(n) {
    const row = { created: clock, sent: null };
    rows.push(row);
    const result = await email.sendThankYouEmail(`Visitor ${n}`, `visitor${n}@example.invalid`, null, 'I pledge to bring my own bottle.');
    const at = clock;
    if (result.success) mark(() => { row.sent = at; });
    return result;
}
async function fill(count = MAX) {
    for (let n = 1; n <= count; n++) { clock += 10 * SECOND; assert.equal((await visitor(n)).success, true, `email ${n} goes out`); }
}
const earlier = (count, ago = HOUR) => { for (let i = 0; i < count; i++) rows.push({ created: clock - ago, sent: clock - ago }); };
const pauseLines = () => said.filter(([, text]) => /paused/.test(text));

test('450 visitor emails go out in 24 hours, and the next one is not sent and says why', async () => {
    clock = HOUR; // this server started an hour ago
    await fill();
    const stopped = await visitor(451);
    assert.equal(transports, 1, 'the emails went to the stand in of the mail library');
    assert.equal(mails.length, MAX, 'emails handed to the mail account');
    assert.equal(stopped.success, false);
    assert.match(stopped.error, /own limit for visitor emails \(450 in 24 hours\)/);
    assert.equal(pauseLines().length, 1, 'the terminal says so, also on the first day of a server');
    for (let id = 1; id <= 12; id++) await report(id);
    assert.deepEqual(pauseLines().map(([, text]) => /Lost & Found/.test(text)), [false, true], 'and has a line of its own for the reports');
});

test('a place comes free 24 hours after its email went out, one by one', async () => {
    const first = clock + 10 * SECOND;
    await fill();
    clock = first + DAY - 1;
    assert.equal((await visitor(451)).success, false, 'just before the 24 hours are over');
    clock = first + DAY + 1;
    assert.equal((await visitor(452)).success, true, 'the place of the first email is free');
    assert.equal((await visitor(453)).success, false, 'the place of the second email is not free yet');
    assert.equal(mails.length, MAX + 1);
});

test('emails that went out before a restart or from the other server count too', async () => {
    earlier(MAX - 1);
    rows.push({ created: clock - HOUR, sent: null }); // a sign off without an email
    assert.equal((await visitor(1)).success, true);
    clock += 10 * SECOND;
    assert.equal((await visitor(2)).success, false);
    assert.equal(mails.length, 1);
});

test('an email still counts when it went out 23 hours ago and its sign off was saved a little more than a day ago', async () => {
    for (let i = 0; i < MAX; i++) rows.push({ created: clock - DAY - HOUR / 2, sent: clock - DAY + HOUR / 2 });
    assert.equal((await visitor(1)).success, false);
});

test('emails of the same moment cannot share a place, in whatever order their counts come back', async () => {
    earlier(MAX - 10);
    let n = 0;
    slowness = () => (n++ * 7) % 11;
    mailServer = async (mail) => { for (let i = 0; i < n % 5; i++) await new Promise(setImmediate); return goesOut(mail); };
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => visitor(i)));
    assert.equal(mails.length, 10);
    assert.deepEqual(results.map((result) => result.success), results.map((_, i) => i < 10), 'the first ten of them, in the order they came');
});

test('a sign off that is marked late does not let one email too many through', async () => {
    earlier(MAX - 1);
    const waiting = [];
    mark = (write) => waiting.push(write);
    assert.equal((await visitor(1)).success, true, 'the last free place');
    clock += SECOND;
    assert.equal((await visitor(2)).success, false, 'the row of the first email does not say yet that it went out');
    waiting.forEach((write) => write());
    clock += 10 * SECOND;
    assert.equal((await visitor(3)).success, false);
    assert.equal(mails.length, 1);
});

test('emails that failed take no place, so a morning without internet does not stop the emails of the afternoon', async () => {
    mailServer = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
    for (let n = 1; n <= MAX + 50; n++) assert.equal((await visitor(n)).error, 'getaddrinfo ENOTFOUND');
    mailServer = goesOut;
    assert.equal((await visitor(501)).success, true);
});

test('a count that fails lets the email go, and one line says so until a count works again', async () => {
    const lines = () => said.filter(([level, text]) => level === 'warn' && /could not be counted/.test(text)).length;
    const wrong = [(callback) => callback(new Error('connect ECONNREFUSED')), (callback) => callback(null, undefined), (callback) => callback(null, { n: null }), () => { throw new Error('no pool'); }];
    for (const [i, answers] of wrong.entries()) {
        answer = answers;
        assert.equal((await visitor(1)).success, true);
        assert.equal((await visitor(2)).success, true);
        assert.equal(lines(), i + 1, 'one line, not one per email');
        answer = null;
        assert.equal((await visitor(3)).success, true);
    }
    answer = () => {}; // MySQL hangs
    const started = Date.now();
    assert.equal((await visitor(4)).success, true);
    assert.ok(Date.now() - started < 15000, 'the email waits for the count a short time only');
    answer = null;
    assert.equal((await visitor(5)).success, true);
});

test('while counts fail now and then, the last count and the emails after it decide, for an hour', async () => {
    earlier(MAX - 3);
    assert.equal((await visitor(1)).success, true, 'the count says 447');
    clock += 60 * SECOND;
    answer = (callback) => setImmediate(() => callback(new Error('Too many connections')));
    assert.deepEqual([(await visitor(2)).success, (await visitor(3)).success, (await visitor(4)).success], [true, true, false], 'two places are left, not 449');
    clock += HOUR + SECOND;
    assert.equal((await visitor(5)).success, true, 'a count of more than an hour ago says nothing any more');
    answer = null;
    assert.equal((await visitor(6)).success, false);
});

test('an email that ends with an error gives its place back', async () => {
    const { send } = require('../../backend/features/email/visitorLimit');
    for (let i = 0; i < MAX; i++) await assert.rejects(send(async () => { throw new Error('made up'); }), /made up/);
    assert.equal((await visitor(1)).success, true);
});

test('when every count fails, a server still stops after 450 emails of its own', async () => {
    answer = (callback) => setImmediate(() => callback(new Error('Unknown column')));
    for (let n = 1; n <= 2000; n++) { clock += SECOND; await visitor(n); }
    assert.equal(mails.length, MAX);
    answer = null;
    await visitor(2001);
});

test('sign offs that are deleted on the same day do not give their places back', async () => {
    await fill();
    rows = [];
    assert.equal((await visitor(451)).success, false);
});

test('sign offs from a time when the clock of the PC was days ahead do not stop the emails of today', async () => {
    earlier(MAX + 50, -3 * DAY);
    assert.equal((await visitor(1)).success, true);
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
    assert.equal((await visitor(451)).success, false);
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
    assert.equal((await visitor(451)).success, false);
    assert.deepEqual(await toAdmins(), [true, true, true]);
    assert.equal(mails.length, MAX + 6);
});

const report = (id) => email.sendLostFoundAlertEmail({ id, item: 'Umbrella' });

test('10 emails about Lost & Found reports go out in 24 hours, and a place comes free when one of them is a day old', async () => {
    const first = clock + HOUR;
    for (let id = 1; id <= 10; id++) { clock += HOUR; assert.equal((await report(id)).success, true, `report ${id}`); }
    for (let id = 11; id <= 13; id++) assert.match((await report(id)).error, /sent 10 emails about Lost & Found reports in 24 hours/);
    assert.deepEqual(mails.map((mail) => mail.subject), Array.from({ length: 10 }, (_, i) => `Lost & Found report LF-${String(i + 1).padStart(5, '0')}: LOST item`));
    assert.deepEqual(pauseLines().map(([level]) => level), ['log'], 'one line, and not a warning that opens an incident');
    assert.match(pauseLines()[0][1], /The reports are still saved/);
    clock = first + DAY - 1;
    assert.equal((await report(14)).success, false);
    clock = first + DAY;
    assert.equal((await report(15)).success, true);
    assert.equal((await report(16)).success, false);
    assert.equal((await visitor(1)).success, true, 'the emails to visitors have a limit of their own');
});

test('reports of the same moment cannot share a place, an email that failed takes none, and no count is needed', async () => {
    mailServer = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
    for (let id = 1; id <= 30; id++) assert.equal((await report(id)).error, 'getaddrinfo ENOTFOUND');
    mailServer = goesOut;
    mails = [];
    answer = () => assert.fail('a query for a report');
    const results = await Promise.all(Array.from({ length: 30 }, (_, id) => report(id)));
    assert.deepEqual(results.map((result) => result.success), results.map((_, i) => i < 10));
    assert.equal(mails.length, 10);
});

test('three days with a visitor every two minutes: never more than 450 emails in any 24 hours, and one console line a day', async () => {
    const sentAt = [];
    for (const start = clock; clock < start + 3 * DAY; clock += 120 * SECOND) if ((await visitor(clock)).success) sentAt.push(clock);
    for (let i = MAX; i < sentAt.length; i++) assert.ok(sentAt[i] - sentAt[i - MAX] >= DAY, `email ${i} came too early`);
    assert.equal(sentAt.length, 3 * MAX, 'and no place stays empty');
    assert.deepEqual(pauseLines().map(([level]) => level), ['log', 'log', 'log'], 'not a warning, so it opens no incident of its own');
    assert.match(pauseLines()[0][1], /its own limit of 450 in 24 hours/);
});

test('a sign off whose email was stopped still gets the start and the failed end of its email in its trace', async () => {
    earlier(MAX);
    const steps = [];
    await traceContext.runWith({ mark: (step, detail) => steps.push([step, detail]) }, () => visitor(451));
    assert.deepEqual(steps, [['email_start', undefined], ['email_done', { success: false }]]);
});
// <Jun Kai end>
