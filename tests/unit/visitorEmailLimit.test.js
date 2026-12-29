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
    getEmailConfig: () => account, getSafeEmailConfig: () => account, saveEmailConfig() {}, emailConfigProblem: () => null, emailConfigState: () => 'ok', emailConfigMark: () => 'the same file'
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

test('the kiosk knows before a try that no email can go out: the ones on their way count too', async () => {
    const { full } = require('../../backend/features/email/visitorLimit');
    earlier(MAX - 2);
    assert.equal(await full(), false);
    let go;
    mailServer = () => new Promise((resolve) => { go = resolve; });
    const first = visitor(1);
    while (!go) await new Promise(setImmediate);
    assert.equal(await full(), false, 'one place is left');
    earlier(1);
    assert.equal(await full(), true, 'the last place belongs to the one on its way');
    go({ messageId: 'made-up', accepted: ['visitor1@example.invalid'] });
    await first;
    assert.equal(await full(), true);
    clock += DAY;
    assert.equal(await full(), false);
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
    assert.deepEqual(steps, [['email_start', undefined], ['email_done', { success: false, refused: true, why: 'limit' }]]);
});

// ---------------------------------------------------------------- the shares
const requestAddress = require('../../backend/core/requestAddress');
const heldBack = require('../../backend/features/email/heldBack');
const held = [];
require('../../backend/core/log').keep = (message) => held.push(Object.keys(heldBack.LINES).find((key) => heldBack.LINES[key] === message) || message);
const NAMES = path.join(HOME, 'tablet-names.json');
const nameTablets = (names) => fs.writeFileSync(NAMES, JSON.stringify({ names }));
let devices = []; // the rows of device_heartbeats as [device id, address, minutes ago]
let asked = 0;
const answers = (ids, minutes, callback) => callback(null, devices.filter(([id, , ago]) => ids.includes(id) && ago <= minutes).map(([, ip]) => ({ ip })));
let tablets = answers;
require('../../backend/core/db').all = (sql, ids, callback) => {
    asked++;
    // the ids and the minutes come from the statement itself, so a wrong statement gives a wrong answer
    const found = /^SELECT ip FROM device_heartbeats\s+WHERE device_id IN \((\?(?:, \?)*)\) AND last_seen >= NOW\(\) - INTERVAL (\d+) MINUTE$/.exec(sql);
    assert.ok(found, sql);
    assert.equal(found[1].split(', ').length, ids.length);
    tablets(ids, Number(found[2]), callback);
};
test.beforeEach(() => { held.length = 0; devices = []; asked = 0; tablets = answers; nameTablets({}); });

const signOffs = (address) => ({ method: 'POST', path: '/submit-feedback', socket: { remoteAddress: address } });
// one sign off through the limit alone: writing the whole email takes 10 ms, and these tests send thousands
async function quickVisitor() {
    const row = { created: clock, sent: null };
    rows.push(row);
    const result = await require('../../backend/features/email/visitorLimit').send(async () => {
        try { await mailServer({ to: 'visitor@example.invalid' }); return { success: true }; } catch (error) { return { success: false, error: error.message }; }
    });
    if (result.success) row.sent = clock;
    return result;
}
// one email whose sign off came from this address, through the real middleware
const from = (address) => new Promise((resolve, reject) => {
    requestAddress.watch(signOffs(address), { end() {} }, () => setImmediate(() => quickVisitor().then(resolve, reject)));
});
async function sentFrom(address, count) {
    let went = 0;
    for (let n = 0; n < count; n++) { clock += 5 * SECOND; if ((await from(address)).success) went++; }
    return went;
}
os.networkInterfaces = () => ({ made: [{ address: '192.168.50.5', family: 'IPv4', internal: false }] }); // the PC's own address
const PHONE = '192.168.50.77', TABLET = '192.168.50.20';
const HALF = 225;
const oneTablet = () => { nameTablets({ 'dev-tablet-1': 'Tablet 1' }); devices = [['dev-tablet-1', TABLET, 1], ['dev-phone-1', PHONE, 0]]; };

test('one address gets half of the emails of 24 hours, and the other half stays for everybody else', async () => {
    const first = clock + 5 * SECOND;
    assert.equal(await sentFrom(PHONE, 235), HALF);
    const stopped = await from(PHONE);
    assert.equal(stopped.refused, true, 'staff read this sentence');
    assert.deepEqual([stopped.success, stopped.why, /^This device used its half of the visitor emails \(225 in 24 hours\)/.test(stopped.error)], [false, 'share', true]);
    assert.deepEqual([held.length, new Set(held)], [11, new Set(['share'])], 'each email that is held back leaves a line');
    assert.equal(await sentFrom('192.168.50.78', 200), 200);
    assert.equal(pauseLines().length, 0);
    const lines = said.filter(([, text]) => /used its half/.test(text));
    assert.equal(lines.length, 1, 'one terminal line a day, not one for each email');
    assert.ok(!said.some(([, text]) => text.includes(PHONE)), 'and no line names the address');
    assert.equal(await sentFrom('192.168.50.79', 40), 25, 'two devices together can still use up the 450');
    assert.equal(held.at(-1), 'limit');
    clock = first + DAY + 1;
    assert.equal(await sentFrom(PHONE, 1), 1, 'a place comes free when an email is a day old');
});

// the days of a centre with three tablets: how many sign offs each one has, and which ones have a name
const everyTablet = { 'dev-tablet-0': 'Tablet 1', 'dev-tablet-1': 'Tablet 2', 'dev-tablet-2': 'Tablet 3' };
for (const [day, counts, names, more = {}] of [
    ['no tablet has a name, 200 at one of them', [200, 120, 80], {}],
    ['no tablet has a name, 180 at one of them', [180, 80, 40], {}],
    ['one of three has a name', [134, 133, 133], { 'dev-tablet-0': 'Tablet 1' }],
    ['the names belong to tablets that were replaced', [134, 133, 133], { 'dev-old-0': 'Tablet 1', 'dev-old-1': 'Tablet 2', 'dev-old-2': 'Tablet 3' }],
    ['one tablet makes a new id at each start', [134, 133, 133], everyTablet, { newId: true }],
    ['every tablet has a name, and one has most sign offs', [300, 60, 40], everyTablet],
    ['every tablet gets a new address each day, and 60 visitors use their phone', [110, 110, 110], everyTablet, { days: 3, phones: 60 }]
]) {
    test(`no visitor loses the email on a normal day: ${day}`, async () => {
        nameTablets(names);
        for (let d = 0; d < (more.days || 1); d++) {
            const morning = clock;
            devices = counts.map((_, i) => [more.newId && i === 0 ? 'dev-new-id' : `dev-tablet-${i}`, `192.168.${50 + d}.2${i}`, 1]);
            const queue = devices.flatMap(([, address], i) => Array.from({ length: counts[i] }, (_, k) => [k / counts[i], address]));
            for (let i = 0; i < (more.phones || 0); i++) queue.push([i / more.phones, `10.9.${d}.${i}`]);
            const lost = {};
            for (const [, address] of queue.sort((a, b) => a[0] - b[0])) if (await sentFrom(address, 1) === 0) lost[address] = (lost[address] || 0) + 1;
            assert.deepEqual(lost, {});
            assert.ok(queue.length >= 300);
            clock = morning + DAY;
        }
    });
}

test('50 made up devices at the address of one phone change nothing for the phone and for the named tablet', async () => {
    oneTablet();
    devices.unshift(...Array.from({ length: 50 }, (_, i) => [`dev-made-up-${i}`, PHONE, 0]));
    assert.equal(await sentFrom(PHONE, 240), HALF);
    assert.equal(await sentFrom(TABLET, 225), 225);
    assert.equal(held.filter((reason) => reason !== 'share').length, 0);
});

test('emails of the same moment from one address cannot share a place', async () => {
    slowness = () => Math.floor(Math.random() * 9);
    const results = await Promise.all(Array.from({ length: 300 }, () => from(PHONE)));
    assert.deepEqual(results.map((result) => result.success), results.map((_, i) => i < HALF));
});

test('the PC itself, the VIP tablet and a named tablet that reported in the last 10 minutes have no half', async (t) => {
    const all = async (address, count) => { clock += 2 * DAY; return sentFrom(address, count); };
    assert.equal(await all('127.0.0.1', 240), 240);
    assert.equal(await all('192.168.50.5', 240), 240);
    assert.equal(asked, 0);
    oneTablet();
    assert.equal(await all(TABLET, 240), 240);
    assert.equal(await all(`::ffff:${TABLET}`, 240), 240, 'its address written the IPv6 way');
    devices[0][1] = `::ffff:${TABLET}`;
    assert.equal(await all(TABLET, 240), 240);
    devices[0][2] = 10;
    assert.equal(await sentFrom(TABLET, 1), 1);
    devices[0][2] = 11;
    assert.equal(await sentFrom(TABLET, 1), 0, 'its address may belong to somebody else by now');
    // two names, and the tablet at this address is the second one
    nameTablets({ 'dev-tablet-9': 'Tablet 9', 'dev-tablet-1': 'Tablet 1' });
    devices[0][2] = 1;
    assert.equal(await sentFrom(TABLET, 1), 1);
    const store = require('../../backend/features/parameters/store');
    const config = store.readParametersConfig();
    t.mock.method(store, 'readParametersConfig', () => ({ ...config, contentSettings: { ...config.contentSettings, vipTabletIp: '192.168.50.30' } }));
    assert.equal(await all('192.168.50.30', 240), 240);
    assert.equal(await all('192.168.50.31', 240), HALF);
});

test('the tablets are only asked for when an address reached its half, and when that fails the email goes out', async () => {
    assert.equal(await sentFrom(PHONE, 226), HALF);
    assert.equal(asked, 0, 'without a name there is nothing to ask');
    clock += 2 * DAY;
    oneTablet();
    assert.equal(await sentFrom(PHONE, HALF), HALF);
    assert.equal(asked, 0);
    const started = Date.now();
    for (const wrong of [(ids, minutes, callback) => callback(new Error('connect ECONNREFUSED')), () => {}]) { tablets = wrong; assert.equal(await sentFrom(PHONE, 1), 1); }
    assert.ok(Date.now() - started < 6000, 'an answer that never comes holds the email up for a short time only');
    assert.equal(asked, 2);
    tablets = answers;
    assert.equal(await sentFrom(PHONE, 1), 0);
});

test('an email that failed takes nothing of a half, and one with no sign off behind it has none', async () => {
    mailServer = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
    assert.equal(await sentFrom(PHONE, 230), 0);
    mailServer = goesOut;
    assert.equal(await sentFrom(PHONE, 230), HALF);
    clock += 2 * DAY;
    for (let n = 0; n < 240; n++) { clock += 5 * SECOND; assert.equal((await quickVisitor()).success, true); }
});

test('a sign off pays for one email, and its address is forgotten right after the answer', async () => {
    const seen = [];
    await new Promise((resolve) => {
        const res = { end() {} };
        requestAddress.watch(signOffs(PHONE), res, () => {
            res.end();
            setImmediate(() => { seen.push(requestAddress.take(), requestAddress.take()); resolve(); });
        });
    });
    await new Promise((resolve) => {
        const res = { end() {} }; // this sign off sends no email. A database connection keeps its context for a later request
        requestAddress.watch(signOffs(PHONE), res, () => { res.end(); setTimeout(() => { seen.push(requestAddress.take()); resolve(); }, 20); });
    });
    for (const req of [{ ...signOffs(PHONE), method: 'GET' }, { ...signOffs(PHONE), path: '/lost-found' }]) requestAddress.watch(req, {}, () => seen.push(requestAddress.take()));
    for (const variant of ['/Submit-Feedback', '/submit-feedback/']) requestAddress.watch({ ...signOffs(PHONE), path: variant }, { end() {} }, () => seen.push(requestAddress.take()));
    assert.deepEqual(seen, [PHONE, null, null, null, null, PHONE, PHONE]);
    assert.deepEqual(['fe80::1%12', '::FFFF:10.0.0.1', '::ffff:0:1', undefined].map(requestAddress.plain), ['fe80::1', '10.0.0.1', '::ffff:0:1', '']);
});
// <Jun Kai end>
