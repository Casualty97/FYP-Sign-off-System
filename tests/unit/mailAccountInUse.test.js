// Owner: Role 3, Jun Kai.
// Unit tests for the login a mail goes out with (currentAccount in backend/features/email/service.js). The admin page and
// the kiosk are two servers that share the mail account file, so a save in one of them must reach the other one before its
// next mail. The file lives in a temp folder, all logins are made up, and the mail library only keeps which login each mail
// used: nothing is ever sent. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeAtomic } = require('../../backend/core/jsonFile');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-account-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
stub('../../backend/core/db', { get: (sql, params, done) => setImmediate(done, null, { n: 0 }), all: (sql, params, done) => setImmediate(done, null, []) });

let sent = []; // every mail as 'login > From'
let checked = []; // the logins that were checked with the mail server
let closed = 0;
let mailServer = async () => {}; // what the mail server does with a mail or a check
require('nodemailer').createTransport = ({ auth }) => ({
    verify: async () => { checked.push(auth.user); await mailServer(); return true; },
    sendMail: async (mail) => { await mailServer(); sent.push(`${auth.user} > ${/<(.*)>/.exec(mail.from)[1]}`); return { messageId: 'made-up', accepted: [mail.to] }; },
    close() { closed++; }
});
let said = [];
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = (...parts) => said.push([level, parts.join(' ')]);

const FILE = at('emailConfig.json');
const account = (name) => ({ provider: 'custom', senderEmail: `${name}@example.test`, custom: { host: 'mail.example.test', port: 587, secure: false, user: name, pass: `made up ${name}` } });
const text = (name) => JSON.stringify(account(name));
// a save by the other server: this process hears nothing of it
const otherServerSaves = (content) => writeAtomic(FILE, content);
// a program that writes into the same file. Two writes inside one tick of the clock look like one, so this waits for the next tick
function writtenInPlace(content) {
    const changedAt = () => fs.statSync(FILE, { bigint: true }).ctimeNs;
    const before = changedAt();
    do {
        fs.writeFileSync(FILE, content);
        fs.utimesSync(FILE, 1000, 1000); // it always has the same time of writing: only the time of the last change tells
    } while (changedAt() === before);
}
otherServerSaves(text('first'));
const service = require('../../backend/features/email/service');
const { checkEmail } = require('../../backend/features/health/checks');

const visitor = () => service.sendThankYouEmail('Alex', 'alex@example.test', null, 'I pledge to refill my bottle.', {});
const WAYS = {
    'the thank you email': visitor,
    'the Lost & Found email': () => service.sendLostFoundAlertEmail({ id: 1, item: 'Umbrella' }),
    'an email to an admin': () => service.sendAdminMail({ to: 'admin@example.test', subject: 'x', text: 'x', html: 'x' }),
    'the badge email': () => service.sendBadgeEmail('alex@example.test', { name: 'Alex', pledge: 'x', pledgeTopics: ['climate-change'] }),
    'the test email': () => service.testEmailService('admin@example.test')
};
test.beforeEach(async () => {
    mailServer = async () => {};
    fs.rmSync(FILE, { recursive: true, force: true });
    otherServerSaves(text('first'));
    assert.equal((await visitor()).success, true);
    sent = []; checked = []; said = []; closed = 0;
});

test('a login saved by the other server is used from the next email on, for every kind of email', async () => {
    let round = 0;
    for (const [name, send] of Object.entries(WAYS)) {
        const login = `round-${++round}`;
        otherServerSaves(text(login));
        assert.equal((await send()).success, true, name);
        assert.deepEqual(sent.splice(0), [`${login} > ${login}@example.test`], name);
    }
    otherServerSaves(text('by hand').replace('"custom"', '"Custom"')); // capital letters do not matter
    await visitor();
    assert.deepEqual(sent.splice(0), ['by hand > by hand@example.test']);
    otherServerSaves(text('checked'));
    assert.deepEqual([(await service.checkEmailService()).sender, checked.pop()], ['checked@example.test', 'checked'], 'the check of System Health');
});

test('the login is not read again while the file is the same one', async (t) => {
    const read = t.mock.method(fs, 'readFileSync');
    const reads = () => read.mock.calls.filter((call) => call.arguments[0] === FILE).length;
    for (const send of Object.values(WAYS)) await send();
    assert.equal(await service.emailReady(), true);
    assert.deepEqual([sent.length, reads()], [5, 0]);
    otherServerSaves(text('second'));
    for (let i = 0; i < 3; i++) await visitor();
    assert.equal(reads(), 1, 'once for the change');
});

test('a sender address changed in place is a change too, with the same length', async () => {
    writtenInPlace(text('first').replace('first@example', 'other@example'));
    await visitor();
    // and when the file has the time of the save before again
    writtenInPlace(text('first').replace('first@example', 'third@example'));
    await visitor();
    assert.deepEqual(sent, ['first > other@example.test', 'first > third@example.test']);
});

test('two saves inside one tick of the clock are two changes', async (t) => {
    const real = fs.statSync; // Windows can give two saves the same times, so the size and the number of the file count too
    t.mock.method(fs, 'statSync', (file, options) => { const info = real(file, options); return file === FILE && options?.bigint ? { ino: info.ino, size: info.size, mtimeNs: 1n, ctimeNs: 1n } : info; });
    await visitor();
    otherServerSaves(text('other')); // another file of the same size
    await visitor();
    fs.writeFileSync(FILE, text('the third')); // the same file with another size
    await visitor();
    assert.deepEqual(sent, ['first > first@example.test', 'other > other@example.test', 'the third > the third@example.test']);
});

test('an account saved while the file is being read reaches the next email', async (t) => {
    const real = fs.readFileSync;
    let saved = false;
    otherServerSaves(text('second'));
    t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        const got = real(file, ...rest);
        if (file === FILE && !saved) { saved = true; otherServerSaves(text('third')); }
        return got;
    });
    await visitor();
    await visitor();
    assert.deepEqual(sent, ['second > second@example.test', 'third > third@example.test']);
});

test('a file that cannot be read keeps the login in use, and the next good file is used', async () => {
    const whole = text('second');
    const broken = {
        'half written': () => otherServerSaves(whole.slice(0, whole.length / 2)),
        empty: () => otherServerSaves(''),
        'not an account': () => otherServerSaves('[]'),
        'an unknown provider': () => otherServerSaves(whole.replace('"custom"', '"pigeon"')),
        gone: () => fs.unlinkSync(FILE),
        'not to be opened': () => { fs.unlinkSync(FILE); fs.mkdirSync(FILE); }
    };
    for (const [how, damage] of Object.entries(broken)) {
        damage();
        for (const send of Object.values(WAYS)) assert.equal((await send()).success, true, how);
        assert.equal(await service.emailReady(), true, how);
        assert.equal(service.initEmailService(), true, `${how}: asking for the state does not lose the login`);
        assert.deepEqual([...new Set(sent.splice(0))], ['first > first@example.test'], how);
        fs.rmSync(FILE, { recursive: true, force: true });
        otherServerSaves(text('first'));
    }
    assert.equal(said.some(([, line]) => /made up/.test(line)), false, 'no line holds a part of a login');
    otherServerSaves(whole);
    await visitor();
    assert.deepEqual(sent, ['second > second@example.test']);
});

test('an account that was emptied sends nothing any more, until there is one again', async () => {
    const none = { provider: 'custom', senderEmail: '', custom: { host: '', port: 587, secure: false, user: '', pass: '' } };
    otherServerSaves(JSON.stringify(none));
    for (const [name, send] of Object.entries(WAYS)) assert.equal((await send()).success, false, name);
    assert.deepEqual([sent, await service.emailReady(), service.initEmailService()], [[], false, false]);
    const check = await service.checkEmailService();
    assert.deepEqual([check.available, check.sender, checked], [false, null, []], 'without a sender the check counts as no account set up');
    otherServerSaves(text('third'));
    assert.equal(service.initEmailService(), true);
    await visitor();
    assert.deepEqual(sent, ['third > third@example.test']);
});

test('an email on its way ends with the login it started with', async () => {
    let letGo;
    const held = new Promise((resolve) => { letGo = resolve; });
    let first = true;
    mailServer = () => { if (!first) return; first = false; return held; };
    const waiting = visitor();
    while (first) await new Promise(setImmediate);
    otherServerSaves(text('second'));
    assert.equal((await visitor()).success, true);
    letGo();
    assert.equal((await waiting).success, true);
    assert.deepEqual([sent, closed], [['second > second@example.test', 'first > first@example.test'], 0]);
});

test('a test email goes out with the login that was checked, and a check names the login it tried', async () => {
    // the account changes, or is emptied, while the mail server is still looking at the login
    for (const next of [text('second'), '{}']) {
        otherServerSaves(text('first'));
        let changed = false;
        mailServer = async () => { if (!changed) { changed = true; otherServerSaves(next); await visitor(); sent = []; } };
        const result = await service.testEmailService('admin@example.test');
        assert.deepEqual([result.success, sent], [true, ['first > first@example.test']]);
        otherServerSaves(text('first'));
        changed = false;
        assert.deepEqual((({ available, sender, service: provider }) => [available, sender, provider])(await service.checkEmailService()), [true, 'first@example.test', 'custom']);
        otherServerSaves(text('first'));
        mailServer = async () => { otherServerSaves(next); mailServer = async () => {}; await visitor(); throw Object.assign(new Error('535'), { code: 'EAUTH', responseCode: 535 }); };
        assert.deepEqual((({ available, sender, fault }) => [available, sender, fault])(await service.checkEmailService()), [false, 'first@example.test', 'refused']);
        mailServer = async () => {};
    }
});

test('the answer about one login is not shown for the next one', async () => {
    assert.equal((await checkEmail(true)).detail.sender, 'first@example.test');
    assert.equal((await checkEmail()).cached, true);
    otherServerSaves(text('second'));
    const fresh = await checkEmail();
    assert.deepEqual([fresh.cached, fresh.detail.sender, checked], [undefined, 'second@example.test', ['first', 'second']]);
    assert.equal((await checkEmail()).cached, true);
});
// <Jun Kai end>
