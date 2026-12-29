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
let noMail = null; // the error of a try to send
const logins = [], sent = [];
require('nodemailer').createTransport = (options) => ({ use() {}, close() {}, verify: () => { logins.push(options.auth); return answer(); }, sendMail: async (mail) => { sent.push(mail.from); if (noMail) throw noMail; return { messageId: '1', accepted: [mail.to] }; } });
const routes = require('../../backend/features/admin/routes');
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
    assert.match(message, /^anna saved the mail account last, at \d+:\d\d [ap]m, after this page had read it\.\n\nSender address: now new-sender@example\.test, before kiosk@example\.test\.\n\nThe form has the newer values and keeps what you changed\. Save again when it is right\.$/);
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
        [{ outlook: { user: 'two@example.test', pass: '' } }, 'Outlook address: now two@example.test, before empty.'], [{ outlook: { user: '', pass: NEW } }, 'Outlook password: now saved, before none.'], [{ custom: { ...other.custom, pass: '' } }, 'SMTP password: now none, before saved.'], [{ senderEmail: '' }, 'Sender address: now empty, before kiosk@example.test.']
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
    assert.match(ben.windows[0].message, /\n\nSMTP password: it may be another one now\. Yours stays in the form\.\n\n/);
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
    const { provider: left, ...hand } = ACCOUNT; // made by hand, without a provider: the saved one counts
    await send('PUT', '/email-config', { ...hand, senderEmail: 'x@example.test', custom: { ...ACCOUNT.custom, pass: 'guess' }, seen: { config: (await send('GET', '/email-config', undefined, 'ben')).body.config, sign: body.sign } }, 'ben');
    assert.deepEqual([left, answers.at(-1).status, saved().custom.pass], ['custom', 409, OWN]);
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
    write({ ...ACCOUNT, senderEmail: '', custom: { ...ACCOUNT.custom, user: 'kiosk@two.example.test' } });
    noMail = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' });
    try { await ben.test(); } finally { noMail = null; }
    assert.match(ben.status(), /[^.]\. It used the account that is saved now \(kiosk@two\.example\.test\), which was changed after this page had read it\. Press Reset to see it\.$/);
});

test('a damaged file can be written new, but not over an account that was repaired meanwhile', async () => {
    write('{ "provider": "cust');
    const [anna, ben] = [await page('anna'), await page('ben')];
    for (const p of [anna, ben]) { p.type('gmail-user', 'centre@example.test'); p.type('gmail-pass', NEW); }
    await anna.save();
    assert.deepEqual([saved().provider, saved().gmail.user, anna.windows], ['gmail', 'centre@example.test', []]);
    ben.type('sender-email', 'ben@example.test'); await ben.save();
    assert.deepEqual([saved().senderEmail, ben.windows.length], ['', 1]);
    assert.equal(ben.windows[0].title, 'Not saved: this page did not have the account');
    assert.match(ben.windows[0].message, /^The saved account could not be read when this page was opened\. It can be read again now\.\n\nProvider: now Gmail\.\nGmail address: now centre@example\.test\.\nGmail app password: now saved\. Yours stays in the form\.\n\n/, 'nobody is blamed, and nothing stood there before');
    assert.match((await page('cara')).status(), /^Settings loaded$/);
    write('{ "provider": "cust');
    assert.match((await page('cara')).status(), /^The mail account file \(emailConfig\.json\) could not be read: it is cut off or damaged\./, 'an empty form does not say that the settings are loaded');
});

test('the account of now comes with the refusal, so the form never waits for a second answer', async () => {
    const ben = await page('ben');
    write({ ...ACCOUNT, senderEmail: 'new@example.test' });
    const real = ben.ctx.fetch; ben.type('smtp-user', 'typed');
    ben.ctx.fetch = async (url, options = {}) => { if (options.method) return real(url, options); throw new Error('no answer'); };
    await ben.save();
    assert.match(ben.status(), /^Not saved: the mail account was changed after this page had read it\.$/);
    assert.deepEqual([ben.windows.length, ben.value('sender-email'), ben.value('smtp-user'), ben.names()], [1, 'new@example.test', 'typed', ['smtp-user']]);
    await ben.save();
    assert.deepEqual([saved().senderEmail, saved().custom.user], ['new@example.test', 'typed']);
});

test('the own choice of a provider stays after a refusal, and spaces or a text that was typed back are no change', async () => {
    const both = { ...ACCOUNT, outlook: { user: 'centre@example.test', pass: OWN } };
    write(both);
    const [ben, cara, dora] = [await page('ben'), await page('cara'), await page('dora')];
    ben.type('email-provider', 'outlook');
    cara.type('smtp-user', 'kiosk two '); await cara.save();
    assert.equal(saved().custom.user, 'kiosk two');
    await ben.save();
    assert.deepEqual([ben.windows.length, ben.value('email-provider'), ben.value('outlook-user'), ben.names()], [1, 'outlook', 'centre@example.test', ['email-provider']]);
    await ben.save();
    assert.equal(saved().provider, 'outlook');
    cara.type('sender-email', 'cara@example.test'); await cara.save();
    assert.equal(cara.value('email-provider'), 'outlook', 'the space after the name that she saved is no text of hers');
    dora.type('smtp-host', 'typed.example.test'); dora.type('email-provider', 'gmail'); dora.type('email-provider', 'custom');
    assert.equal(dora.value('smtp-host'), 'typed.example.test');
    dora.type('smtp-host', 'mail.example.test'); dora.type('email-provider', 'gmail'); dora.type('email-provider', 'custom');
    assert.deepEqual([dora.value('smtp-host'), dora.names()], ['mail.example.test', []]);
    const early = open(); // the list is used before the account was read
    early.type('email-provider', 'custom'); early.run('renderEmailFields()');
    assert.equal(early.value('smtp-secure'), 'false', 'a choice is never empty');
});

// a save that waits for the mail server until go() is called
function waiting() { const held = {}; answer = () => new Promise((done) => { held.go = () => done(true); }); return held; }

test('the page was loaded again or left while a save was on its way: the next save is not made from an older account', async () => {
    const anna = await page('anna'), held = waiting();
    anna.type('sender-email', 'new-sender@example.test');
    let first = anna.save(); await settle();
    anna.answer = true;
    await anna.press('loadEmailConfig()'); await settle();
    assert.equal(anna.value('sender-email'), 'kiosk@example.test', 'the change was given up on the page, but its save was made already');
    held.go(); await first; await settle();
    assert.equal(saved().senderEmail, 'new-sender@example.test');
    assert.deepEqual([anna.value('sender-email'), anna.names(), anna.status()], ['new-sender@example.test', [], 'Saved. The mail server accepted the settings.'], 'the page shows what was saved');
    const all = anna.ctx.fetch, reads = []; anna.ctx.fetch = (url, options) => { if (!options?.method && /email-config$/.test(url)) reads.push(url); return all(url, options); };
    anna.type('smtp-user', 'kiosk two'); first = anna.save(); await settle(); held.go(); await first; await settle();
    assert.deepEqual([saved().custom.user, reads.length], ['kiosk two', 0], 'only the save during which it was loaded again reads it once more');
    anna.ctx.fetch = all;
    anna.type('sender-email', 'third@example.test');
    first = anna.save(); await settle();
    const real = anna.ctx.fetch; anna.ctx.fetch = async () => { throw new Error('no answer'); };
    await anna.press('loadEmailConfig()'); await settle();
    held.go(); await first; await settle();
    assert.deepEqual([anna.get('email-save').disabled, saved().senderEmail], [true, 'third@example.test'], 'Save stays grey as long as the saved account could not be read');
    const before = anna.status(); await anna.save();
    assert.equal(anna.status(), before, 'and nothing is sent when it is pressed all the same');
    anna.ctx.fetch = real;
    await anna.show('dashboard'); await anna.show('email-management'); await settle();
    anna.type('sender-email', 'fourth@example.test');
    first = anna.save(); await settle();
    await anna.show('dashboard');
    held.go(); await first; await settle();
    assert.deepEqual([anna.windows.length, saved().senderEmail, anna.status().slice(0, 18)], [0, 'fourth@example.test', 'Checking the login'], 'it is saved, and nothing is written on the page that was left');
});

test('a refusal opens no window over another page, and none over a form that was loaded again', async () => {
    const ben = await page('ben');
    let held = waiting();
    ben.answer = true;
    ben.type('smtp-user', 'typed'); let first = ben.save(); await settle();
    await ben.show('dashboard');
    write({ ...ACCOUNT, senderEmail: 'meanwhile@example.test' });
    held.go(); await first; await settle();
    assert.deepEqual([ben.page(), ben.windows.length, ben.said], ['dashboard', 0, 'Not saved: the mail account was changed after this page had read it.']);
    await ben.show('email-management'); await settle();
    held = waiting(); ben.said = null;
    ben.type('smtp-user', 'typed'); first = ben.save(); await settle();
    await ben.press('loadEmailConfig()'); await settle();
    write({ ...ACCOUNT, senderEmail: 'again@example.test' });
    held.go(); await first; await settle();
    assert.deepEqual([ben.windows.length, ben.said, ben.value('smtp-user')], [0, 'Not saved: the mail account was changed after this page had read it.', 'kiosk']);
    ben.type('smtp-user', 'typed'); answer = async () => true; await ben.save();
    assert.deepEqual([ben.windows.length, saved().senderEmail, saved().custom.user], [0, 'again@example.test', 'typed'], 'the page has read the account again after the refusal, so the next save is from the account of now');
});

test('another provider shows its saved account, and a look at it or a text that was given up is no change', async () => {
    const both = { ...ACCOUNT, provider: 'outlook', outlook: { user: 'centre@example.test', pass: OWN }, custom: { ...ACCOUNT.custom, port: 465, secure: true } };
    write(both);
    let ben = await page('ben');
    const fields = (...ids) => ids.map((id) => ben.value(id));
    ben.type('email-provider', 'custom');
    assert.deepEqual([fields('smtp-host', 'smtp-port', 'smtp-secure', 'smtp-user', 'smtp-pass'), ben.names()], [['mail.example.test', '465', 'true', 'kiosk', MASK], ['email-provider']]);
    ben.type('smtp-host', 'given-up.example.test'); ben.type('smtp-user', 'given up');
    ben.type('email-provider', 'outlook');
    assert.deepEqual(ben.names(), []);
    ben.type('sender-email', 'ben@example.test');
    write({ ...both, provider: 'custom' });
    await ben.save();
    assert.deepEqual([fields('email-provider', 'smtp-host', 'smtp-port', 'smtp-secure', 'smtp-user'), ben.names()], [['custom', 'mail.example.test', '465', 'true', 'kiosk'], ['sender-email']], 'what was given up does not come back in the form that is saved next');
    assert.match(ben.windows[0].message, /\n\nProvider: now Custom SMTP, before Outlook \(Office 365\)\.\n\n/);
    await ben.save();
    assert.deepEqual([saved().custom, saved().senderEmail], [both.custom, 'ben@example.test']);
    // he stays at Custom: the port and the kind of connection that he never touched are the saved ones
    write(both); ben = await page('ben');
    ben.type('email-provider', 'custom'); ben.type('smtp-user', 'typed');
    write({ ...both, provider: 'custom', senderEmail: 'anna@example.test' });
    await ben.save(); await ben.save();
    assert.deepEqual([saved().custom.port, saved().custom.secure, saved().custom.user, saved().senderEmail], [465, true, 'typed', 'anna@example.test']);
    // only looked at
    write(both); ben = await page('ben');
    ben.type('email-provider', 'gmail'); ben.type('email-provider', 'outlook'); ben.type('sender-email', 'ben@example.test');
    write({ ...both, provider: 'gmail', gmail: { user: 'new@example.test', pass: NEW } });
    await ben.save();
    assert.deepEqual([fields('email-provider', 'gmail-user', 'gmail-pass'), ben.names()], [['gmail', 'new@example.test', MASK], ['sender-email']]);
    await ben.press('loadEmailConfig()'); await settle();
    write(both); ben = await page('ben'); ben.answer = true;
    ben.type('email-provider', 'custom'); ben.type('smtp-host', 'given-up.example.test'); ben.type('email-provider', 'outlook');
    write({ ...both, provider: 'custom' });
    await ben.press('loadEmailConfig()'); await settle();
    assert.deepEqual([fields('email-provider', 'smtp-host'), ben.names()], [['custom', 'mail.example.test'], []], 'Reset shows the saved account and nothing else');
});

test('what was typed for another provider is still there after a refusal, and the window says so', async () => {
    const ben = await page('ben');
    ben.type('smtp-user', 'typed before');
    ben.type('email-provider', 'gmail'); ben.type('gmail-user', 'ben@example.test'); ben.type('gmail-pass', NEW);
    write({ ...ACCOUNT, senderEmail: 'anna@example.test' });
    await ben.save();
    assert.deepEqual([ben.value('email-provider'), ben.value('gmail-user'), ben.value('gmail-pass')], ['gmail', 'ben@example.test', NEW]);
    assert.match(ben.windows[0].message, /\n\nWhat was typed for Custom SMTP is not saved either\. It is there again when you choose it\.\n\nThe form/);
    ben.type('email-provider', 'custom');
    assert.deepEqual([ben.value('smtp-user'), ben.names()], ['typed before', ['smtp-user']]);
    ben.type('smtp-user', 'kiosk'); ben.type('smtp-port', '465'); write({ ...ACCOUNT, senderEmail: 'cara@example.test' }); await ben.save();
    assert.match(ben.windows[1].message, /\n\nWhat was typed for Gmail is not saved either\. /, 'the one that is on the form is told above');
});

test('while the mail server is asked nobody can type into the form, and it is free again after every answer', async () => {
    for (const [name, end] of [['taken', async () => true], ['refused', async () => { throw Object.assign(new Error('no'), { code: 'EAUTH' }); }], ['older', async () => { write({ ...ACCOUNT, senderEmail: 'anna@example.test' }); return true; }], ['no answer', null]]) {
        write(ACCOUNT);
        const ben = await page('ben'), real = ben.ctx.fetch, form = ben.get('email-form');
        let go; const wait = new Promise((done) => { go = done; });
        answer = async () => { await wait; return end(); };
        if (!end) ben.ctx.fetch = async (url, options) => { if (options?.method !== 'PUT') return real(url, options); assert.ok(options.signal, 'it does not wait for ever'); await wait; throw new Error('timeout'); };
        ben.type('smtp-user', 'two');
        assert.equal(form.inert, false);
        const save = ben.save(); await settle();
        assert.deepEqual([form.inert, ben.status()], [true, 'Checking the login with the mail server, this can take 15 seconds...'], name);
        go(); await save; await settle();
        assert.equal(form.inert, false, name);
        assert.match(ben.status(), { taken: /^Saved\./, refused: /^Not saved: the mail server refused this login/, older: /^Not saved: the mail account was changed/, 'no answer': /^No answer came, so it is not known whether this was saved\. Press Reset to see the saved account\.$/ }[name]);
    }
});

test('what was saved is not typed text any more: it does not come back after somebody else saved', async () => {
    const [anna, ben] = [await page('anna'), await page('ben')];
    anna.type('smtp-host', 'anna.example.test'); anna.type('smtp-pass', 'of anna'); anna.type('email-provider', 'gmail'); anna.type('email-provider', 'custom'); // a look at the other one
    await anna.save();
    assert.equal(saved().custom.host, 'anna.example.test');
    await ben.press('loadEmailConfig()'); await settle();
    ben.type('smtp-host', 'ben.example.test'); ben.type('smtp-pass', NEW); await ben.save();
    anna.type('email-provider', 'gmail'); anna.type('gmail-pass', 'new one'); await anna.save();
    assert.equal(anna.windows.length, 1);
    anna.type('email-provider', 'custom');
    assert.deepEqual([anna.value('smtp-host'), anna.value('smtp-pass')], ['ben.example.test', MASK]);
});

test('a page that was opened again during the save says that the account could not be read, and never "Saved" over an empty form', async () => {
    const anna = await page('anna'), held = waiting(), real = anna.ctx.fetch;
    anna.type('sender-email', 'new-sender@example.test'); const save = anna.save(); await settle();
    anna.answer = true; await anna.show('dashboard'); await anna.show('email-management'); await settle();
    assert.equal(anna.status(), 'Checking the login with the mail server, this can take 15 seconds...', 'also on the page that was opened again');
    anna.ctx.fetch = async (url, options) => { if (options?.method === 'PUT') return real(url, options); throw new Error('no answer'); };
    held.go(); await save; await settle();
    assert.match(anna.status(), /^The saved settings could not be read: .* Press Reset to try again\.$/);
    assert.equal(anna.get('email-save').disabled, true);
});

test('nothing can be typed or saved while the account is read, and Reset during it waits for the same answer', async () => {
    const ben = await page('ben'), real = ben.ctx.fetch, waits = [];
    ben.ctx.fetch = async (url, options) => { if (options?.method || !/email-config$/.test(url)) return real(url, options); assert.ok(options.signal, 'it does not wait for ever'); const given = await real(url, options); return new Promise((done, no) => { waits.push({ go: () => done(given), no: () => no(new Error('no answer')) }); }); };
    const held = () => [ben.get('email-form').inert, ben.get('email-save').disabled];
    assert.deepEqual(held(), [false, false]);
    const first = ben.press('loadEmailConfig()'); await settle();
    assert.deepEqual(held(), [true, true]);
    await ben.save();
    assert.deepEqual([logins.length, ben.windows.length], [0, 0], 'Save does nothing while it is read');
    const second = ben.press('loadEmailConfig()'); await settle();
    assert.equal(waits.length, 1, 'no second load, so none can answer late');
    waits[0].go(); await Promise.all([first, second]); await settle();
    assert.deepEqual([...held(), ben.status(), ben.names()], [false, false, 'Settings loaded', []]);
    write({ ...ACCOUNT, senderEmail: 'anna@example.test' });
    const last = ben.press('loadEmailConfig()'); await settle(); waits[1].no(); await last; await settle();
    assert.deepEqual(held(), [false, true]);
    assert.match(ben.status(), /^The saved settings could not be read/);
    const after = ben.press('loadEmailConfig()'); await settle(); waits[2].go(); await after; await settle();
    assert.deepEqual([...held(), ben.value('sender-email')], [false, false, 'anna@example.test'], 'the next one is asked anew');
});

test('what was given up with Reset does not come back, also not with a second press before the answer', async () => {
    const ben = await page('ben'), real = ben.ctx.fetch, waits = [];
    ben.type('smtp-host', 'given-up.example.test'); ben.type('smtp-pass', NEW);
    ben.type('email-provider', 'gmail'); ben.run('renderEmailFields()'); ben.draws = true;
    ben.ctx.addEventListener('change', ({ target }) => { if (target.id === 'email-provider') ben.run('renderEmailFields()'); }); // its onchange
    ben.ctx.fetch = async (url, options) => { if (options?.method || !/email-config$/.test(url)) return real(url, options); const given = await real(url, options); return new Promise((done) => { waits.push(() => done(given)); }); };
    ben.answer = true;
    const first = ben.press('loadEmailConfig()'); await settle();
    assert.deepEqual([ben.value('email-provider'), ben.value('smtp-host'), ben.value('smtp-pass')], ['custom', 'mail.example.test', MASK]);
    const second = ben.press('loadEmailConfig()'); await settle();
    waits.forEach((go) => go()); await Promise.all([first, second]); await settle();
    assert.deepEqual([ben.value('smtp-host'), ben.value('smtp-pass'), ben.names(), ben.status()], ['mail.example.test', MASK, [], 'Settings loaded']);
    ben.type('sender-email', 'ben@example.test'); await ben.save();
    assert.deepEqual([saved().custom.host, saved().custom.pass === ACCOUNT.custom.pass, saved().senderEmail], ['mail.example.test', true, 'ben@example.test']);
});

test('Reset gives up what was typed for a provider that is not chosen any more, also without a question', async () => {
    const ben = await page('ben'), choose = (name) => { ben.type('email-provider', name); ben.run('renderEmailFields()'); };
    choose('gmail'); ben.type('gmail-user', 'given-up@example.test'); choose('custom');
    assert.deepEqual(ben.names(), []);
    await ben.press('loadEmailConfig()'); await settle();
    choose('gmail');
    assert.equal(ben.value('gmail-user'), ACCOUNT.gmail?.user || '');
});

test('a page that was opened again during the save does not say "Saved" when the file cannot be read', async () => {
    const anna = await page('anna'), held = waiting();
    anna.type('sender-email', 'new-sender@example.test'); const save = anna.save(); await settle();
    anna.answer = true; await anna.show('dashboard'); await anna.show('email-management'); await settle();
    const real = anna.ctx.fetch; anna.ctx.fetch = async (url, options) => { if (!options?.method && /email-config$/.test(url)) write('{ "provider": "cust'); return real(url, options); };
    held.go(); await save; await settle();
    assert.match(anna.status(), /^The mail account file \(emailConfig\.json\) could not be read/);
});

test('without a typed password a save says what is wrong with the file, and only asks for the password when that helps', async (t) => {
    const ben = await page('ben');
    write('{ "provider": "cust');
    ben.type('smtp-pass', ''); await ben.save();
    assert.match(ben.status(), /^Not saved\. The mail account file \(emailConfig\.json\) could not be read: .* To save the account new, type its password too\.$/);
    const state = require('../../backend/features/email/configStore'), seen = require('../../backend/features/email/accountSeen'), said = {};
    t.mock.method(state, 'emailConfigState', () => 'unreadable'); t.mock.method(state, 'emailConfigProblem', () => 'It could not be opened just now.');
    const res = { status: (code) => { said.code = code; return res; }, json: (body) => { said.error = body.error; } };
    for (const custom of [{ pass: MASK }, { pass: '' }, {}]) {
        said.code = said.error = null;
        assert.equal(seen.refused(res, { provider: 'custom', custom, seen: { config: {}, sign: '' } }), true);
        assert.deepEqual(said, { code: 409, error: 'Not saved. It could not be opened just now.' }, 'its password does not open a file that another program holds');
    }
    assert.equal(seen.refused(res, { provider: 'custom', custom: { pass: NEW }, seen: { config: {}, sign: '' } }), false, 'a whole login goes on');
});

test('a save that failed after its page was left is told on the page that is open then', async () => {
    const anna = await page('anna'), held = {};
    answer = () => new Promise((done, not) => { held.no = () => not(Object.assign(new Error('no'), { code: 'EAUTH' })); });
    anna.type('smtp-user', 'two'); const save = anna.save(); await settle();
    anna.answer = true; await anna.show('dashboard');
    held.no(); await save; await settle();
    assert.match(anna.said, /^Not saved: the mail server refused this login/);
});

test('after a refusal the card at the top and the preview are read again too', async () => {
    const ben = await page('ben'), read = [];
    write({ ...ACCOUNT, senderEmail: 'anna@example.test' });
    ben.ctx.loadEmailHealth = () => { read.push('card'); }; ben.ctx.loadEmailPreview = () => { read.push('preview'); };
    ben.type('smtp-user', 'two'); await ben.save();
    assert.deepEqual(read, ['card', 'preview']);
});

test('blanks in a file that was written by hand are no change of this page', async () => {
    write({ ...ACCOUNT, senderEmail: ' kiosk@example.test ', custom: { ...ACCOUNT.custom, user: 'kiosk ', host: 'mail.example.test' } });
    const ben = await page('ben');
    write({ ...ACCOUNT, senderEmail: ' anna@example.test', custom: { ...ACCOUNT.custom, user: 'anna' } });
    ben.type('smtp-port', '465'); await ben.save();
    assert.match(ben.windows[0].message, /\n\nSender address: now anna@example\.test, before kiosk@example\.test\.\nSMTP username: now anna, before kiosk\.\n\n/);
    assert.deepEqual([ben.value('sender-email'), ben.value('smtp-user'), ben.value('smtp-port')], ['anna@example.test', 'anna', '465']);
    write({ ...ACCOUNT, senderEmail: null }); ben.answer = true; await ben.press('loadEmailConfig()'); await settle();
    assert.deepEqual([ben.value('sender-email'), ben.names()], ['', []]);
});

test('an emptied password field is no password of this page, and after a save the field shows that one is saved', async () => {
    const cara = await page('cara'); cara.type('smtp-pass', ''); await cara.save();
    assert.deepEqual([saved().custom.pass, cara.value('smtp-pass'), cara.names()], [OWN, MASK, []], 'the saved one stays');
    write(ACCOUNT); const ben = await page('ben');
    write({ ...ACCOUNT, senderEmail: 'anna@example.test' });
    ben.type('smtp-pass', ''); await ben.save();
    assert.doesNotMatch(ben.windows[0].message, /password/i);
});

test('the window says that a password can be another one too, and never that something of this page stays when nothing was typed', async () => {
    const [anna, ben, cara] = [await page('anna'), await page('ben'), await page('cara')];
    anna.type('sender-email', 'anna@example.test'); anna.type('smtp-pass', NEW); await anna.save();
    ben.type('smtp-pass', 'made up for three'); await ben.save();
    assert.match(ben.windows[0].message, /\n\nSender address: now anna@example\.test, before kiosk@example\.test\.\nSMTP password: it may be another one now\. Yours stays in the form\.\n\n/);
    const held = waiting(); await cara.press('loadEmailConfig()'); await settle();
    cara.type('smtp-user', 'typed'); const first = cara.save(); await settle();
    write({ ...saved(), custom: { ...saved().custom, pass: 'made up for four' } });
    held.go(); await first; await settle();
    assert.match(cara.windows[0].message, /\n\nEvery part that can be shown is the same\. The password may be another one now\.\n\n/);
    assert.equal(saved().custom.pass, 'made up for four');
});

test('a file that cannot be read is no change of somebody: the page names the file and leaves the form', async () => {
    const [anna, ben] = [await page('anna'), await page('ben')];
    anna.type('smtp-user', 'two'); await anna.save(); await ben.press('loadEmailConfig()'); await settle();
    ben.field('email-test-to'); ben.type('email-test-to', 'staff@example.test');
    ben.type('sender-email', 'ben@example.test');
    write('{ "provider": "cust');
    await ben.test();
    assert.doesNotMatch(ben.status(), /which was changed after this page/);
    await ben.save();
    assert.deepEqual([ben.windows.length, ben.value('smtp-host'), ben.value('sender-email')], [0, 'mail.example.test', 'ben@example.test'], ben.status());
    assert.match(ben.status(), /^Not saved\. The mail account file \(emailConfig\.json\) could not be read: .* To save the account new, type its password too\.$/);
    ben.type('smtp-pass', NEW); await ben.save(); // typed again, it repairs the file, as before
    assert.deepEqual([saved().custom.pass, saved().custom.host, saved().senderEmail, ben.windows.length], [NEW, 'mail.example.test', 'ben@example.test', 0]);
    answer = async () => { write('{ "provider": "cust'); return true; };
    ben.type('smtp-user', 'three'); await ben.save();
    assert.match(ben.status(), /^Not saved\. The mail account file \(emailConfig\.json\) could not be read: it is cut off or damaged\./);
    assert.deepEqual([ben.windows.length, ben.value('smtp-user')], [0, 'three']);
});
// <Jun Kai end>
