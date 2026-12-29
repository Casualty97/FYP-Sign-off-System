// Owner: Role 3, Jun Kai.
// Two admins with the Mail Account page open. The real page files ask the real routes, on a settings file in a temp folder. The
// mail server is a stand in, and every login and password here is made up. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of ['log', 'warn', 'debug', 'error', 'info']) console[name] = () => {};
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'two-admins-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const FILE = path.join(DIR, 'emailConfig.json');
Object.assign(require('../../backend/core/paths'), { dataFile: (name) => path.join(DIR, name), DATA: DIR, UPLOADS: path.join(DIR, 'uploads') });
const audit = [];
const database = (sql, params, done) => { if (/audit_logs/.test(sql)) audit.push(params); setImmediate(() => (typeof params === 'function' ? params : done)?.call({ changes: 1 }, null, [])); };
const db = require.resolve('../../backend/core/db');
require.cache[db] = { id: db, filename: db, loaded: true, exports: { all: database, get: database, run: database, query: database, pool: {}, promise: () => ({ query: async () => [[]] }), sidePool: () => ({ promise: () => ({ query: async () => [[]] }) }) } };
let answer = async () => true;
const logins = [], sent = [];
require('nodemailer').createTransport = (options) => ({ use() {}, close() {}, verify: () => { logins.push(options.auth); return answer(); }, sendMail: async (mail) => { sent.push(mail.from); return { messageId: '1', accepted: [mail.to] }; } });
const routes = require('../../backend/features/admin/routes');
const store = require('../../backend/features/email/configStore');
const { open, settle } = require('./helpers/unsavedPage');

const OWN = 'made up for one', NEW = 'made up for two', MASK = '********';
const ACCOUNT = { provider: 'custom', senderEmail: 'kiosk@example.test', gmail: { user: 'centre@example.test', pass: '' }, outlook: { user: '', pass: '' }, custom: { host: 'mail.example.test', port: 587, secure: false, user: 'kiosk', pass: OWN } };
const write = (cfg) => fs.writeFileSync(FILE, typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
const saved = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const answers = [];
function send(method, url, body, who) {
    return new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: url, body: body && JSON.parse(JSON.stringify(body)), query: {}, headers: {}, ip: '127.0.0.1', connection: {}, session: { user: { id: 1, username: who, role: 'system_admin' } }, get() {} };
        const res = { statusCode: 200, locals: {}, on() {}, once() {}, set: () => res, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { const given = { status: res.statusCode, body: JSON.parse(JSON.stringify(value)) }; answers.push(given); resolve(given); } };
        routes.handle(req, res, (error) => reject(error || new Error(`no route for ${url}`)));
    });
}
// a page of one admin, with the account as it is saved now. say: the windows it opened, status: the line under the test message
async function page(who) {
    const p = open(), windows = [];
    Object.assign(p.ctx, {
        uiAlert: async (words) => { windows.push(words); },
        fetch: async (url, options = {}) => { const given = await send(options.method || 'GET', url.replace('/api/admin', ''), options.body && JSON.parse(options.body), who); return { ok: given.status < 400, status: given.status, json: async () => given.body }; }
    });
    p.element('email-status');
    p.ctx.addEventListener('change', ({ target }) => { if (target.id === 'email-provider') p.run('renderEmailFields()'); }); // its onchange
    await p.show('email-management');
    await settle();
    const wait = async (code) => { await p.run(code); await settle(); };
    return Object.assign(p, { windows, save: () => wait('saveEmailConfig()'), test: () => wait('sendTestEmail()'), status: () => p.get('email-status').innerHTML.replace(/<[^>]+>/g, '') });
}
test.beforeEach(() => { write(ACCOUNT); answer = async () => true; for (const list of [logins, sent, answers, audit]) list.length = 0; });

test('the second save does not put the old sender back: it is refused, the page says what changed and keeps what was typed', async () => {
    const [anna, ben] = [await page('anna'), await page('ben')];
    anna.type('sender-email', 'new-sender@example.test');
    await anna.save();
    assert.equal(saved().senderEmail, 'new-sender@example.test');
    ben.type('smtp-user', 'kiosk two');
    logins.length = 0;
    await ben.save();
    assert.deepEqual([saved().senderEmail, saved().custom.user], ['new-sender@example.test', 'kiosk'], 'nothing of the second save is written');
    assert.deepEqual([logins, audit.length], [[], 1], 'the mail server was not asked, and only the first save is in Audit Logs');
    assert.equal(ben.windows.length, 1);
    const { title, message } = ben.windows[0];
    assert.equal(title, 'Not saved: the mail account was changed');
    assert.match(message, /^anna changed the mail account at \d+:\d\d [ap]m, after this page had read it\.\n\nSender address: now new-sender@example\.test, before kiosk@example\.test\.\n\nThe form has the newer values and keeps what you changed\. Save again when it is right\.$/);
    assert.match(ben.status(), /^Not saved: the mail account was changed after this page had read it\.$/);
    assert.deepEqual([ben.value('sender-email'), ben.value('smtp-user'), ben.names()], ['new-sender@example.test', 'kiosk two', ['smtp-user']], 'what was typed still counts as not saved');
    await ben.save();
    assert.deepEqual([saved().senderEmail, saved().custom.user, saved().custom.pass], ['new-sender@example.test', 'kiosk two', OWN]);
    assert.equal(ben.windows.length, 1, 'the second press saves without a window');
});

test('the same part changed by both: the window names both values, and only a second press saves the own one', async () => {
    const [anna, ben] = [await page('anna'), await page('ben')];
    anna.type('sender-email', 'anna@example.test'); await anna.save();
    ben.type('sender-email', 'ben@example.test'); await ben.save();
    assert.match(ben.windows[0].message, /Sender address: now anna@example\.test, before kiosk@example\.test\. Yours stays in the form: ben@example\.test\./);
    assert.deepEqual([saved().senderEmail, ben.value('sender-email')], ['anna@example.test', 'ben@example.test']);
    await ben.save();
    assert.equal(saved().senderEmail, 'ben@example.test');
});

test('every part of the account counts, also the one of a provider that is not chosen', async () => {
    const other = structuredClone(ACCOUNT);
    for (const [change, words] of [
        [{ custom: { ...other.custom, host: 'two.example.test' } }, 'SMTP host: now two.example.test, before mail.example.test.'], [{ custom: { ...other.custom, port: 465 } }, 'SMTP port: now 465, before 587.'],
        [{ custom: { ...other.custom, secure: true } }, 'Connection: now SSL, before STARTTLS.'], [{ custom: { ...other.custom, user: 'two' } }, 'SMTP username: now two, before kiosk.'],
        [{ gmail: { user: 'two@example.test', pass: '' } }, 'Gmail address: now two@example.test, before centre@example.test.'], [{ gmail: { user: 'centre@example.test', pass: NEW } }, 'Gmail app password: now saved, before none.'],
        [{ outlook: { user: 'two@example.test', pass: '' } }, 'Outlook address: now two@example.test, before empty.'], [{ outlook: { user: '', pass: NEW } }, 'Outlook password: now saved, before none.'], [{ senderEmail: '' }, 'Sender address: now empty, before kiosk@example.test.']
    ]) {
        write(ACCOUNT);
        const ben = await page('ben');
        write({ ...ACCOUNT, ...change });
        const now = fs.readFileSync(FILE, 'utf8');
        ben.type('smtp-user', 'typed');
        await ben.save();
        assert.equal(fs.readFileSync(FILE, 'utf8'), now, words);
        assert.match(ben.windows[0].message, /^The mail account was changed after this page had read it\. Who changed it is not known\.\n\n/);
        assert.ok(ben.windows[0].message.includes(`\n\n${words}${words.startsWith('SMTP username') ? ' Yours stays in the form: typed.' : ''}\n\n`), ben.windows[0].message);
    }
});

test('another provider was saved meanwhile: the form stays at the own one while something is typed there, else it takes the new one', async () => {
    const [typed, sender] = [await page('ben'), await page('cara')];
    write({ ...ACCOUNT, provider: 'gmail', gmail: { user: 'new@example.test', pass: NEW }, custom: { ...ACCOUNT.custom, host: 'two.example.test' } });
    typed.type('smtp-user', 'kiosk two');
    await typed.save();
    assert.match(typed.windows[0].message, /Provider: now Gmail, before Custom SMTP\. Yours stays in the form: Custom SMTP\.\n/);
    assert.deepEqual(['email-provider', 'smtp-user', 'smtp-host', 'smtp-port'].map((id) => typed.value(id)), ['custom', 'kiosk two', 'two.example.test', '587']);
    assert.deepEqual(typed.names().sort(), ['email-provider', 'smtp-user'].sort());
    sender.type('sender-email', 'cara@example.test');
    await sender.save();
    assert.deepEqual(['email-provider', 'gmail-user', 'gmail-pass', 'sender-email'].map((id) => sender.value(id)), ['gmail', 'new@example.test', MASK, 'cara@example.test']);
    assert.match(sender.windows[0].message, /Provider: now Gmail, before Custom SMTP\.\n/);
    await sender.save();
    assert.deepEqual([saved().provider, saved().senderEmail, saved().gmail.pass], ['gmail', 'cara@example.test', NEW]);
});

test('a new password on both pages: the second one is refused, and one that was only read never counts', async () => {
    const [anna, ben, cara] = [await page('anna'), await page('ben'), await page('cara')];
    anna.type('smtp-pass', NEW); await anna.save();
    assert.equal(anna.value('smtp-pass'), MASK, 'a password that was saved is no new one for the next save');
    assert.deepEqual(anna.names(), []);
    ben.type('smtp-pass', 'made up for three'); await ben.save();
    assert.equal(saved().custom.pass, NEW);
    assert.match(ben.windows[0].message, /\n\nIt was saved again, perhaps with another password\. Yours stays in the form\.\n\n/);
    assert.equal(ben.value('smtp-pass'), 'made up for three');
    const dora = await page('dora'); write({ ...saved(), gmail: { user: 'centre@example.test', pass: NEW } }); dora.type('email-provider', 'gmail'); dora.type('gmail-user', 'centre@example.test'); dora.type('gmail-pass', 'made up for four'); await dora.save();
    assert.match(dora.windows[0].message, /\nGmail app password: now saved, before none\. Yours stays in the form\.\n/);
    write({ ...saved(), gmail: ACCOUNT.gmail });
    cara.type('sender-email', 'cara@example.test'); await cara.save();
    assert.deepEqual([cara.windows.length, saved().senderEmail, saved().custom.pass], [0, 'cara@example.test', NEW], 'the masked password keeps the newer one');
    anna.type('smtp-user', 'again'); await anna.save(); // cara changed the sender
    await anna.save();
    assert.deepEqual([saved().custom.pass, saved().custom.user], [NEW, 'again'], 'the password of the first save did not come back');
});

test('saving several times in a row on one page asks nothing, and a second press during a save does nothing', async () => {
    const anna = await page('anna');
    for (const name of ['one', 'two', 'three']) { anna.type('smtp-user', name); await anna.save(); assert.equal(saved().custom.user, name); }
    let go; answer = () => new Promise((done) => { go = () => done(true); });
    logins.length = 0;
    anna.type('smtp-user', 'four');
    const first = anna.save(); await settle();
    await anna.save();
    go(); await first; await settle();
    assert.deepEqual([logins.length, saved().custom.user, anna.windows.length, anna.get('email-save').disabled], [1, 'four', 0, false]);
    answer = async () => { throw Object.assign(new Error('no'), { code: 'EAUTH' }); };
    anna.type('smtp-user', 'five'); await anna.save();
    assert.match(anna.status(), /^Not saved: the mail server refused this login/);
    assert.equal(anna.get('email-save').disabled, false, 'after a refusal it can be pressed again');
});

test('an account that is saved while the mail server is asked wins too', async () => {
    const ben = await page('ben');
    answer = async () => { write({ ...ACCOUNT, senderEmail: 'meanwhile@example.test' }); return true; };
    ben.type('smtp-user', 'late'); await ben.save();
    assert.deepEqual([saved().senderEmail, saved().custom.user, ben.windows.length], ['meanwhile@example.test', 'kiosk', 1]);
    assert.deepEqual([ben.value('sender-email'), ben.value('smtp-user')], ['meanwhile@example.test', 'late']);
});

test('no answer holds a password, whatever a page says it had seen, and a page from before this rule changes nothing', async () => {
    const { body } = await send('GET', '/email-config', undefined, 'ben');
    await send('PUT', '/email-config', { ...ACCOUNT, custom: { ...ACCOUNT.custom, pass: MASK }, senderEmail: 'x@example.test', seen: { config: { custom: { pass: 'guess' }, 'custom.pass': 1, __proto__: 1 }, sign: body.sign } }, 'ben');
    await send('PUT', '/email-config', { ...ACCOUNT, custom: { ...ACCOUNT.custom, pass: 'guess' }, seen: { config: body.config, sign: 'guess' } }, 'ben');
    for (const seen of [undefined, null, 'x', 1]) {
        const { status, body: said } = await send('PUT', '/email-config', { ...ACCOUNT, senderEmail: 'old@example.test', seen }, 'ben');
        assert.deepEqual([status, /^This page is older than the last update of the kiosk, so nothing was changed\. Load it again \(F5\)/.test(said.error)], [409, true]);
    }
    assert.deepEqual([saved(), logins], [ACCOUNT, []]);
    assert.equal(answers.map((a) => a.status).join(' '), '200 409 409 409 409 409 409');
    assert.ok(!JSON.stringify(answers).includes(OWN));
    assert.match(body.sign, /^[0-9a-f]{64}$/);
    await send('PUT', '/email-config', { ...ACCOUNT, custom: { ...ACCOUNT.custom, pass: MASK }, senderEmail: 'x@example.test', seen: body }, 'ben');
    assert.deepEqual([answers.at(-1).status, JSON.stringify(answers).includes(OWN)], [200, false]);
});

test('the test message says which account it used when the page shows an older one', async () => {
    const [anna, ben] = [await page('anna'), await page('ben')];
    for (const p of [anna, ben]) { p.field('email-test-to'); p.type('email-test-to', 'staff@example.test'); }
    await ben.test();
    assert.equal(ben.status(), 'Test email sent successfully.');
    anna.type('sender-email', 'new-sender@example.test'); await anna.save();
    await ben.test();
    assert.equal(ben.status(), 'Test email sent successfully. It used the account that is saved now (new-sender@example.test), which was changed after this page had read it. Press Reset to see it.');
    assert.match(sent.at(-1), /new-sender@example\.test/);
    assert.equal(ben.value('email-test-to'), 'staff@example.test');
    await anna.test();
    assert.equal(anna.status(), 'Test email sent successfully.', 'the page that saved it shows it');
});

test('a damaged file can be written new, but not over an account that was repaired meanwhile', async () => {
    write('{ "provider": "cust');
    const [anna, ben] = [await page('anna'), await page('ben')];
    for (const p of [anna, ben]) { p.type('gmail-user', 'centre@example.test'); p.type('gmail-pass', NEW); }
    await anna.save();
    assert.deepEqual([saved().provider, saved().gmail.user, anna.windows], ['gmail', 'centre@example.test', []]);
    ben.type('sender-email', 'ben@example.test'); await ben.save();
    assert.deepEqual([saved().senderEmail, ben.windows.length], ['', 1]);
    assert.match(ben.windows[0].message, /Provider: now Gmail, before none\./);
});

test('the newer account cannot be read after a refusal: the page says so and saves nothing', async () => {
    const ben = await page('ben');
    write({ ...ACCOUNT, senderEmail: 'new@example.test' });
    const real = ben.ctx.fetch; ben.type('smtp-user', 'typed');
    ben.ctx.fetch = async (url, options = {}) => { if (options.method) return real(url, options); throw new Error('no answer'); };
    await ben.save();
    assert.match(ben.status(), /^The saved settings could not be read: no answer from the server\. Press Reset to try again\.$/);
    assert.deepEqual([ben.windows.length, ben.get('email-save').disabled, ben.value('smtp-user')], [0, true, 'typed']);
    assert.equal(store.getSafeEmailConfig().senderEmail, 'new@example.test');
});
// <Jun Kai end>
