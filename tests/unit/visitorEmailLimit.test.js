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

// ---------------------------------------------------------------- the shares
const requestAddress = require('../../backend/core/requestAddress');
const heldBack = require('../../backend/features/email/heldBack');
const held = [];
require('../../backend/core/log').keep = (message) => held.push(Object.keys(heldBack.LINES).find((key) => heldBack.LINES[key] === message) || message);
const NAMES = path.join(HOME, 'tablet-names.json');
const nameTablets = (names) => fs.writeFileSync(NAMES, JSON.stringify({ names }));
let devices = []; // the rows of device_heartbeats as [device id, address, seconds ago], the last seen first
let lookups = 0;
let tabletList = (callback) => callback(null, devices.map(([device_id, ip, seconds_ago]) => ({ device_id, ip, seconds_ago })));
require('../../backend/core/db').all = (sql, params, callback) => { assert.match(sql, /FROM device_heartbeats/); lookups++; tabletList(callback); };
const listWorks = tabletList;
test.beforeEach(() => { held.length = 0; devices = []; lookups = 0; tabletList = listWorks; nameTablets({}); });

const signOffs = (address) => ({ method: 'POST', path: '/submit-feedback', socket: { remoteAddress: address } });
// one email whose sign off came from this address, through the real middleware
const from = (address, n = 1) => new Promise((resolve, reject) => {
    requestAddress.watch(signOffs(address), { end() {} }, () => setImmediate(() => visitor(n).then(resolve, reject)));
});
async function sentFrom(address, count) {
    let went = 0;
    for (let n = 0; n < count; n++) { clock += 5 * SECOND; if ((await from(address, n)).success) went++; }
    return went;
}
const PHONE = '192.168.50.77', TABLET = '192.168.50.20';
const oneTablet = () => { nameTablets({ 'dev-tablet-1': 'Tablet 1' }); devices = [['dev-tablet-1', TABLET, 40], ['dev-phone-1', PHONE, 5]]; };

test('with a named tablet an unknown address gets 50 emails in 24 hours, and the tablet and the PC itself have no share', async () => {
    oneTablet();
    const first = clock + 5 * SECOND;
    assert.equal(await sentFrom(PHONE, 60), 50);
    const stopped = await from(PHONE);
    assert.deepEqual([stopped.success, /This device reached its share/.test(stopped.error)], [false, true]);
    assert.deepEqual([held.length, new Set(held)], [11, new Set(['share'])], 'each email that is held back leaves a line');
    assert.equal(await sentFrom('192.168.50.78', 3), 3, 'another phone still gets its emails');
    assert.equal(await sentFrom(TABLET, 120), 120);
    assert.equal(await sentFrom('127.0.0.1', 100), 100);
    clock = first + DAY + 1;
    assert.equal(await sentFrom(PHONE, 1), 1, 'a place comes free when an email is a day old');
    assert.equal(pauseLines().length, 0);
    const lines = said.filter(([, text]) => /reached the share/.test(text));
    assert.equal(lines.length, 1, 'one terminal line a day, not one for each email');
    assert.ok(!said.some(([, text]) => text.includes(PHONE)), 'and no line names the address');
});

test('while no tablet has a name every address gets 150, a tablet that is only listed too', async () => {
    devices = [['dev-phone-1', PHONE, 5]];
    assert.equal(await sentFrom(PHONE, 160), 150);
    assert.equal(await sentFrom(TABLET, 160), 150);
    assert.equal(await sentFrom('192.168.50.79', 160), 150, 'without names nothing is reserved');
    assert.equal((await from('192.168.50.80')).error, require('../../backend/features/email/visitorLimit').STOPPED, 'now the 450 are used');
    assert.equal(held.at(-1), 'limit');
});

test('many unknown addresses together get 300 emails, and the last 150 stay for the devices of the centre', async () => {
    oneTablet();
    assert.equal(await sentFrom(TABLET, 60), 60);
    let went = 0;
    for (let i = 1; i <= 14; i++) went += await sentFrom(`10.0.0.${i}`, 20);
    assert.equal(went, 280, 'the 60 of the tablet do not count');
    devices[0][2] = 5 * 60 * 60; // the tablet was switched off: the emails it sent are still not those of a phone
    for (let i = 15; i <= 20; i++) went += await sentFrom(`10.0.0.${i}`, 20);
    assert.equal(went, 300);
    assert.match((await from('10.0.0.99')).error, /not known as the centre's own reached their share/);
    assert.equal(held.at(-1), 'reserve');
    devices[0][2] = 30;
    assert.equal(await sentFrom(TABLET, 100), 90, 'the tablet goes on up to the 450');
    assert.equal(held.at(-1), 'limit');
});

test('emails of the same moment from one address cannot share a place', async () => {
    oneTablet();
    slowness = () => Math.floor(Math.random() * 9);
    const results = await Promise.all(Array.from({ length: 100 }, (_, n) => from(PHONE, n)));
    assert.deepEqual(results.map((result) => result.success), results.map((_, i) => i < 50));
});

test('only a named tablet that reported in the last 10 minutes and the VIP tablet count as the centre\'s own', async (t) => {
    oneTablet();
    devices[0][2] = 601;
    assert.equal(await sentFrom(TABLET, 55), 50, 'its address may belong to somebody else by now');
    devices[0][2] = 600;
    assert.equal(await sentFrom(TABLET, 5), 5);
    const store = require('../../backend/features/parameters/store');
    const config = store.readParametersConfig();
    t.mock.method(store, 'readParametersConfig', () => ({ ...config, contentSettings: { ...config.contentSettings, vipTabletIp: '192.168.50.30' } }));
    assert.equal(await sentFrom('::ffff:192.168.50.30', 60), 60, 'the VIP tablet, its address written the IPv6 way');
    assert.equal(await sentFrom('192.168.50.31', 60), 50);
});

test('the tablets are only looked up when a share is reached, and when they cannot be looked up the email goes out', async () => {
    oneTablet();
    assert.equal(await sentFrom(PHONE, 50), 50);
    assert.equal(lookups, 0);
    const wrong = [(callback) => callback(new Error('connect ECONNREFUSED')), (callback) => callback(Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' })), () => {}];
    const started = Date.now();
    for (const list of wrong) { tabletList = list; assert.equal(await sentFrom(PHONE, 1), 1); }
    assert.ok(Date.now() - started < 8000, 'a list that never comes holds the email up for a short time only');
    assert.equal(lookups, 3);
    // 50 phones reported after the tablet, and the list ends after 50: whether this address is the tablet is not known
    tabletList = listWorks;
    devices = Array.from({ length: 50 }, (_, i) => [`dev-phone-${i}`, `10.0.1.${i}`, 20]);
    assert.equal(await sentFrom(TABLET, 55), 55);
    const stops = async () => assert.equal(await sentFrom(TABLET, 1), 0);
    devices[49][2] = 601; // the list goes back far enough, so the tablet did not report
    await stops();
    devices = devices.slice(0, 49); // a list that is not full holds every device
    await stops();
    devices = [['dev-tablet-1', '192.168.50.21', 10], ...devices]; // full, but the tablet is in it, at another address now
    await stops();
    assert.match(fs.readFileSync(path.join(__dirname, '../../backend/features/health/checks.js'), 'utf8'), /FROM device_heartbeats\s+ORDER BY last_seen DESC\s+LIMIT 50`/);
});

test('an email that failed takes nothing of a share, and one with no sign off behind it has no share', async () => {
    oneTablet();
    mailServer = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
    assert.equal(await sentFrom(PHONE, 60), 0);
    mailServer = goesOut;
    assert.equal(await sentFrom(PHONE, 60), 50);
    for (let n = 0; n < 60; n++) assert.equal((await visitor(n)).success, true);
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
