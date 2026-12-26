// Owner: Role 3, Jun Kai.
// Unit tests for a mail account that is changed while a server runs (backend/features/email/service.js). The admin server
// saves it, and the kiosk server, which sends the visitors' emails, has to notice. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {};

const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-mail-change-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
paths.dataFile = (name) => path.join(HOME, name);
fs.copyFileSync(path.join(paths.DEFAULTS, 'parametersConfig.json'), paths.dataFile('parametersConfig.json'));

// no test may reach a real mail server: each login only notes the emails and checks it was used for
let made = 0;
const used = [];
require('nodemailer').createTransport = (options) => {
    made++;
    const who = options.auth.user;
    return {
        verify: async () => { used.push(['check', who]); return true; },
        sendMail: async (mail) => { used.push(['mail', who, mail.from]); return { messageId: '1' }; },
        close() {}
    };
};
// and none may reach a real database: a MySQL that runs on this computer would keep this file from ending
const db = require.resolve('../../backend/core/db');
require.cache[db] = { id: db, filename: db, loaded: true, exports: { get: (sql, params, back) => setImmediate(back, null, { n: 0 }) } };
const email = require('../../backend/features/email/service');

// what the admin server does when an account is saved: the file changes, and this process is not told
const FILE = paths.dataFile('emailConfig.json');
const account = (name) => ({ provider: 'custom', senderEmail: `${name}@example.test`, custom: { host: 'mail.example.test', port: 587, secure: false, user: name, pass: `made up for ${name}` } });
const savedElsewhere = (settings) => fs.writeFileSync(FILE, typeof settings === 'string' ? settings : JSON.stringify(settings));
const usedBy = async (work) => { used.length = 0; const answer = await work(); return { answer, who: [...new Set(used.map((entry) => entry[1]))] }; };

const visitor = { name: 'Mei Lin', email: 'mei@example.test', pledge: 'I will recycle', pledgeTopics: ['waste'] };
const WAYS = {
    'the thank you email': () => email.sendThankYouEmail(visitor.name, visitor.email, null, visitor.pledge),
    'the badge email': () => email.sendBadgeEmail(visitor.email, visitor),
    'the Lost and Found email to staff': () => email.sendLostFoundAlertEmail({ id: 1, item: 'Umbrella' }),
    'an email to an admin': () => email.sendAdminMail({ to: 'staff@example.test', subject: 'Hello', text: 'Hello' }),
    'the check of the Health page': () => email.checkEmailService(),
    'the test email': () => email.testEmailService('staff@example.test')
};

for (const [name, send] of Object.entries(WAYS)) {
    test(`${name} uses the account that was saved last, without a restart`, async () => {
        savedElsewhere(account('first'));
        await email.reloadEmailService();
        assert.deepEqual((await usedBy(send)).who, ['first']);
        savedElsewhere(account('second'));
        assert.deepEqual((await usedBy(send)).who, ['second']);
    });
}

test('the sender address changes together with the login', async () => {
    savedElsewhere(account('first'));
    await email.reloadEmailService();
    savedElsewhere(account('second'));
    await usedBy(WAYS['an email to an admin']);
    assert.match(used[0][2], /second@example\.test/);
});

test('as long as the account stays the same, no new login is made', async () => {
    savedElsewhere(account('first'));
    await email.reloadEmailService();
    made = 0;
    for (let i = 0; i < 3; i++) for (const send of Object.values(WAYS)) await send();
    assert.equal(made, 0);
});

test('a file that is damaged, gone or names an unknown provider does not stop the emails of a server that has a login', async () => {
    for (const broken of ['{ "provider": "cust', null, { ...account('first'), provider: 'pigeon' }]) {
        savedElsewhere(account('first'));
        await email.reloadEmailService();
        if (broken === null) fs.rmSync(FILE); else savedElsewhere(broken);
        const { answer, who } = await usedBy(WAYS['an email to an admin']);
        assert.deepEqual([answer.success, who], [true, ['first']], String(broken));
        savedElsewhere(account('second'));
        assert.deepEqual((await usedBy(WAYS['an email to an admin'])).who, ['second'], 'and the next good account is used');
    }
});
// <Jun Kai end>
