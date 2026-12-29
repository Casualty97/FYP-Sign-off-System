// Owner: Role 3, Jun Kai.
// Unit tests for the settings files the admin page saves (backend/core/settingsFile.js): the kiosk settings, the mail
// account, the badge email texts, the start screen texts and the pledge topics. A file that is cut off or damaged is
// read as the built in settings (the kiosk settings: as the ones this server read last, see settingsKept.test.js), is
// copied before anything is saved over it, and is never quoted in a log line or an answer. Every store and route runs for real on a temp folder, with a stand-in database, so backend/data is never
// touched. All logins in here are made up. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-files-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);

const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
// every audit row and other statement the routes send to the database
const asked = [];
let outcome = { error: null, changes: 1 };
const ask = function (sql, params, done) {
    if (typeof params === 'function') { done = params; params = []; }
    asked.push({ sql: String(sql), params });
    if (outcome.first) outcome.first();
    if (done) done.call({ lastID: 41, changes: outcome.changes }, outcome.error, outcome.rows || []);
};
stub('../../backend/core/db', { all: ask, get: ask, run: ask, query: ask, pool: { query: ask, promise: () => ({ query: async () => [[]] }), on() {} }, sidePool: () => ({ promise: () => ({ query: async () => [[]] }) }), onNewPool() {} });
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });
// no test may reach a real mail server, so the mail library only makes these stand-ins. mailServer is what the server
// answers when a login is checked: an error is a login that did not work, and the accounts that were asked are kept
let mailServer = async () => true;
const loginsAsked = [];
let closed = 0;
require('nodemailer').createTransport = (options) => ({
    verify: () => { loginsAsked.push(options); return mailServer(options); },
    sendMail: async () => { throw new Error('no email leaves a test'); },
    close() { closed++; }
});
// the real paths, with the settings files and the uploads in the temp folder
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });

const settingsFile = require('../../backend/core/settingsFile');
const parameters = require('../../backend/features/parameters/store');
const email = require('../../backend/features/email/configStore');
const templates = require('../../backend/features/email/templateStore');
const adminRoutes = require('../../backend/features/admin/routes');
const pledgeRoutes = require('../../backend/features/pledgeboard/routes');
const emailRoutes = require('../../backend/features/email/adminRoutes');

// one request to a router by a signed-in System Admin: { status, body }
// a save of the mail account says what the page had seen (mailAccountTwoAdmins.test.js): here it is the account as it is now
const seenNow = () => require('../../backend/features/email/accountSeen').forPage();
function send(router, method, url, body = {}) {
    if (method === 'PUT' && url === '/email-config') body = { seen: seenNow(), ...body };
    return new Promise((resolve, reject) => {
        const req = {
            method, url, originalUrl: url, body, query: {}, headers: { 'user-agent': 'unit test' }, ip: '127.0.0.1', connection: {},
            session: { user: { id: 1, username: 'tester', role: 'system_admin' }, destroy(done) { done(null); }, data_export_unlocked: true, data_export_unlock_time: Date.now() }, get() { return undefined; }
        };
        const res = {
            statusCode: 200, headersSent: false,
            set() { return res; }, setHeader() {}, getHeader() {}, clearCookie() {}, once() {},
            status(code) { res.statusCode = code; return res; },
            json(value) { resolve({ status: res.statusCode, body: value }); return res; },
            send(value) { return res.json(value); }
        };
        router.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
}

// everything written to the console while the work runs
async function logOf(work) {
    const lines = [];
    const real = {};
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
        real[level] = console[level];
        console[level] = (...args) => lines.push(args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    }
    let result;
    try { result = await work(); } finally { Object.assign(console, real); }
    return { lines, result };
}
const quiet = async (work) => (await logOf(work)).result;

const FORM = { background: '', landingSubtitle: 'Our own subtitle', showLandingPageQRCode: true };
const mail = (sender) => ({ provider: 'gmail', senderEmail: sender, gmail: { user: 'made-up-user', pass: 'made-up-pass' }, outlook: { user: '', pass: '' }, custom: { host: '', port: 587, secure: false, user: '', pass: '' } });

// Each settings file through its real functions: save(text) keeps the text in it, read() gives the text back, and
// builtIn is what read() gives when the file has no text of its own. keeps: a server goes on with the text it read last.
const STORES = [
    {
        name: 'parametersConfig.json', keeps: true, builtIn: parameters.readParametersConfig().feedbackMessages.thankYouTitle,
        read: () => parameters.readParametersConfig().feedbackMessages.thankYouTitle,
        save: (text) => parameters.updateCategory('feedbackMessages', { thankYouTitle: text })
    },
    {
        name: 'emailConfig.json', builtIn: '',
        read: () => email.getEmailConfig().senderEmail,
        save: (text) => { email.saveEmailConfig(mail(text)); return true; }
    },
    {
        name: 'badgeEmailTemplates.json', builtIn: templates.DEFAULT_TEMPLATES['ocean-guardian'].subject,
        read: () => templates.getBadgeEmailTemplates()['ocean-guardian'].subject,
        save: (text) => { templates.saveBadgeEmailTemplates({ 'ocean-guardian': { subject: text, message: 'm', highlights: [] } }); return true; }
    },
    {
        name: 'form-ui.json', builtIn: '',
        read: async () => (await send(adminRoutes, 'GET', '/form-ui')).body.landingTitle,
        save: async (text) => (await send(adminRoutes, 'PUT', '/form-ui', { ...FORM, landingTitle: text })).body.success === true
    },
    {
        name: 'pledge-topics.json', builtIn: 'Climate Change',
        read: async () => (await send(pledgeRoutes, 'GET', '/admin/topics')).body.topics[0].label,
        save: async (text) => (await send(pledgeRoutes, 'PUT', '/admin/topics', { topics: [{ value: 'one', label: text }] })).body.success === true
    }
];
const copiesOf = (name) => fs.readdirSync(DIR).filter((f) => f.startsWith(name.replace(/\.json$/, '.damaged-'))).sort();
const goodCopies = (name) => fs.readdirSync(DIR).filter((f) => f.startsWith(name.replace(/\.json$/, '.good-'))).sort();
// an empty data folder, and a server that has just started
const clear = () => {
    fs.mkdirSync(DIR, { recursive: true });
    for (const f of fs.readdirSync(DIR)) fs.rmSync(at(f), { recursive: true, force: true });
    for (const { name } of STORES) Object.assign(settingsFile.open(name).entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
};
// what a server reads while the file is broken: the text it read last, or the built in one
const whileBroken = (store, last) => (store.keeps ? last : store.builtIn);
// a server that never had a good file of the kiosk settings, so it has nothing to go on with
const CLEAN_UP = ' The clean up for "Temporary retention (days)" deletes no photo and no email meanwhile.';
const neverRead = () => { settingsFile.open('parametersConfig.json').entry.kept = null; };

for (const store of STORES) {
    test(`${store.name}: half a file is read as the built in settings, and is kept as a copy when a save replaces it`, async () => {
        clear();
        await quiet(() => store.save('Our own text'));
        assert.equal(await store.read(), 'Our own text');
        const whole = fs.readFileSync(at(store.name));
        const half = whole.subarray(0, Math.floor(whole.length / 2));
        fs.writeFileSync(at(store.name), half);
        assert.equal(await quiet(store.read), whileBroken(store, 'Our own text'));
        assert.deepEqual(fs.readFileSync(at(store.name)), half, 'reading changes nothing');
        assert.equal(await quiet(() => store.save('Saved after the damage')), true);
        assert.equal(await store.read(), 'Saved after the damage');
        const copies = copiesOf(store.name);
        assert.equal(copies.length, 1, 'one copy of the damaged file is kept');
        assert.deepEqual(fs.readFileSync(at(copies[0])), half, 'the copy holds every byte of the damaged file');
    });
}

test('the kiosk settings are never read half written while another process saves them 200 times', async () => {
    clear();
    // a long text makes each write take longer than one step of the disk
    const SAVER = `
        const path = require('path');
        const [, dir, backend] = process.argv;
        Object.assign(require(path.join(backend, 'core/paths')), { dataFile: (name) => path.join(dir, name), DATA: dir });
        const store = require(path.join(backend, 'features/parameters/store'));
        console.log = () => {};
        let failed = 0;
        let last = 0;
        for (let i = 1; i <= 200; i++) {
            const ok = store.updateCategory('feedbackMessages', { thankYouTitle: 'v' + i, consentPrompt: 'x'.repeat(200000), pledgePrompt: 'v' + i });
            if (ok) last = i; else failed++;
        }
        process.stdout.write(JSON.stringify({ failed, last }));
    `;
    await quiet(() => parameters.updateCategory('feedbackMessages', { thankYouTitle: 'v0', pledgePrompt: 'v0' }));
    const saver = spawn(process.execPath, ['-e', SAVER, DIR, path.join(__dirname, '../../backend')], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    saver.stdout.on('data', (chunk) => { out += chunk; });
    let running = true;
    const ended = new Promise((resolve) => saver.on('close', (code) => { running = false; resolve(code); }));
    const seen = new Set();
    let reads = 0;
    let wrong = 0;
    await quiet(async () => {
        while (running) {
            const texts = parameters.readParametersConfig().feedbackMessages;
            reads++;
            if (/^v\d+$/.test(texts.thankYouTitle) && texts.thankYouTitle === texts.pledgePrompt) seen.add(texts.thankYouTitle);
            else wrong++;
            await new Promise((resolve) => setImmediate(resolve));
        }
    });
    assert.equal(await ended, 0);
    const { failed, last } = JSON.parse(out);
    console.log(`${reads} reads next to 200 saves: ${seen.size} saved versions seen, ${wrong} wrong reads, ${failed} failed saves`);
    assert.ok(seen.size > 20, `the reads ran next to the saves (${seen.size} versions seen in ${reads} reads)`);
    assert.equal(wrong, 0, `${wrong} of ${reads} reads gave the built in settings or a mix of two saves`);
    // next to reads without a break Windows can refuse a swap for longer than a save waits; that save says it failed and
    // the one before it stays (12 of 200 in the worst of 120 runs)
    assert.equal(parameters.readParametersConfig().feedbackMessages.thankYouTitle, `v${last}`);
    assert.ok(failed <= 20, `${failed} of 200 saves failed because the file was being read`);
});

const PARAMS = STORES[0];
const MAIL = STORES[1];
const FORM_UI = STORES[3];
const { writeJsonAtomic } = require('../../backend/core/jsonFile');
const vm = require('vm');

// what a damaged file can look like; a list where settings belong is damaged, and the other way round for the topics
const KINDS = (name) => ({
    'an empty file': '',
    'only spaces': '  \n',
    'only zeros, as after a power cut': '\0'.repeat(400),
    'the word null': 'null',
    'a number': '7',
    [name === 'pledge-topics.json' ? 'settings in place of a list' : 'a list in place of settings']: name === 'pledge-topics.json' ? '{"a":1}' : '[{"a":1}]'
});

for (const store of STORES) {
    test(`${store.name}: an empty file, null, zeros and the wrong kind of content all count as damaged`, async () => {
        for (const [kind, text] of Object.entries(KINDS(store.name))) {
            clear();
            fs.writeFileSync(at(store.name), text);
            assert.equal(await quiet(store.read), store.builtIn, kind);
            assert.equal(fs.readFileSync(at(store.name), 'utf8'), text, `${kind}: reading changes nothing`);
            assert.equal(await quiet(() => store.save('New')), true, kind);
            assert.equal(await store.read(), 'New', kind);
            assert.deepEqual(copiesOf(store.name).map((f) => fs.readFileSync(at(f), 'utf8')), [text], `${kind}: the damaged file is kept`);
        }
    });

    test(`${store.name}: a missing file is a new kiosk: no copy, no warning, and nothing for System Health`, async () => {
        clear();
        const { lines, result } = await logOf(store.read);
        assert.equal(result, store.builtIn);
        assert.deepEqual(lines.filter((l) => l.includes('⚠️')), []);
        assert.deepEqual(settingsFile.problems(), []);
        assert.equal(await quiet(() => store.save('First')), true);
        assert.deepEqual(copiesOf(store.name), []);
        assert.deepEqual(settingsFile.problems(), []);
    });

    test(`${store.name}: when the disk is full half way through a save, the old file is still there and the save says it failed`, async (t) => {
        clear();
        await quiet(() => store.save('Before'));
        const old = fs.readFileSync(at(store.name));
        const real = fs.writeFileSync;
        const full = t.mock.method(fs, 'writeFileSync', (file, data, options) => {
            real(file, String(data).slice(0, 40), options);
            throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        });
        const saved = await quiet(async () => { try { return await store.save('After'); } catch { return false; } });
        assert.ok(full.mock.callCount() > 0, 'the save tried to write');
        full.mock.restore();
        assert.equal(saved, false);
        assert.deepEqual(fs.readFileSync(at(store.name)), old);
        assert.equal(await store.read(), 'Before');
        assert.deepEqual(fs.readdirSync(DIR), [store.name], 'no half temp file is left behind');
    });

    test(`${store.name}: nothing is saved over a damaged file when the copy cannot be made`, async (t) => {
        clear();
        fs.writeFileSync(at(store.name), '{"half":');
        const real = fs.writeFileSync;
        const refuse = t.mock.method(fs, 'writeFileSync', (file, data, options) => {
            if (!String(file).includes('.damaged-')) return real(file, data, options);
            real(file, '{', options);
            throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        });
        const saved = await quiet(async () => { try { return await store.save('After'); } catch { return false; } });
        assert.equal(refuse.mock.callCount(), 1);
        refuse.mock.restore();
        assert.equal(saved, false);
        assert.equal(fs.readFileSync(at(store.name), 'utf8'), '{"half":');
        assert.deepEqual(fs.readdirSync(DIR), [store.name], 'no half copy is left behind');
    });

    test(`${store.name}: a file another program holds is not damaged, and is never saved over`, async (t) => {
        clear();
        await quiet(() => store.save('Ours'));
        await store.read();
        const real = fs.readFileSync;
        const held = t.mock.method(fs, 'readFileSync', (file, options) => {
            if (String(file) === at(store.name)) throw Object.assign(new Error('EBUSY: resource busy or locked, open'), { code: 'EBUSY' });
            return real(file, options);
        });
        assert.equal(await quiet(store.read), whileBroken(store, 'Ours'), 'the kiosk keeps running');
        const saved = await quiet(async () => { try { return await store.save('Other'); } catch { return false; } });
        const [problem] = settingsFile.problems();
        held.mock.restore();
        assert.equal(saved, false);
        assert.equal(problem.name, store.name);
        assert.match(problem.text, /could not be opened just now\..* until it opens again\.( The clean up .* meanwhile\.)? Nothing is saved over the file while it cannot be opened\.$/);
        assert.doesNotMatch(problem.text, /damaged/);
        assert.equal(await store.read(), 'Ours');
        assert.deepEqual([copiesOf(store.name), goodCopies(store.name), settingsFile.problems()], [[], [], []]);
        // a page opened while the file was held shows the built in settings, so the file a save replaces is kept
        const ours = fs.readFileSync(at(store.name));
        assert.equal(await quiet(() => store.save('Other')), true, 'a save works again once the file opens');
        if (store.keeps) {
            assert.deepEqual([goodCopies(store.name), settingsFile.problems()], [[], []], 'that page showed what is in the file, so there is nothing to keep or to tell');
            return;
        }
        assert.deepEqual(goodCopies(store.name).map((f) => fs.readFileSync(at(f))), [ours]);
        assert.equal(await quiet(() => store.save('Another')), true);
        assert.deepEqual([goodCopies(store.name).length, copiesOf(store.name).length], [1, 0], 'only the first save after it makes a copy');
        assert.match(settingsFile.problems()[0].text, /^The .* file \(\S+\) could not be read for a while, so a page may have shown the built in settings\. A copy of it was kept on .*, just before a save: \S+\.good-\d{8}-\d{6}\.json in the data folder of the kiosk\. Check /);
    });
}

test('a save made from the built in settings is refused when the file opens again in the middle of it', async (t) => {
    clear();
    await quiet(() => parameters.updateCategory('feedbackMessages', { thankYouTitle: 'Ours', consentPrompt: 'Our prompt' }));
    parameters.readParametersConfig();
    neverRead();
    const old = fs.readFileSync(at(PARAMS.name));
    const real = fs.readFileSync;
    let tries = 0;
    const held = t.mock.method(fs, 'readFileSync', (file, options) => {
        // held for the read, free again for the save right after it
        if (String(file) === at(PARAMS.name) && ++tries <= 5) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        return real(file, options);
    });
    assert.equal(await quiet(() => PARAMS.save('Other')), false);
    held.mock.restore();
    assert.ok(tries > 5, 'the save looked at the file after it was free');
    assert.deepEqual(fs.readFileSync(at(PARAMS.name)), old, 'the settings nobody saw are still there');
    assert.equal(await quiet(() => PARAMS.save('Other')), true, 'the next save works');
    assert.equal(parameters.readParametersConfig().feedbackMessages.consentPrompt, 'Our prompt');
});

test('a read in the middle of a save gives the saved settings, not the built in ones', async (t) => {
    for (const store of STORES) {
        clear();
        await quiet(() => store.save('Ours'));
        fs.renameSync(at(store.name), at(`${store.name}.4711.tmp`)); // the moment before the new file gets its name
        const real = fs.readFileSync;
        let looks = 0;
        const look = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
            if (String(file) === at(store.name) && ++looks === 3) fs.renameSync(at(`${store.name}.4711.tmp`), at(store.name));
            return real(file, ...rest);
        });
        const { lines, result } = await logOf(store.read);
        look.mock.restore();
        assert.equal(result, 'Ours', store.name);
        assert.equal(looks, 3, store.name);
        assert.deepEqual(lines, []);
    }
});

test('a file that is held for a moment only is read in full', async (t) => {
    clear();
    await quiet(() => PARAMS.save('Ours'));
    const real = fs.readFileSync;
    let from = null;
    t.mock.method(fs, 'readFileSync', (file, options) => {
        if (String(file) === at(PARAMS.name) && performance.now() - (from ??= performance.now()) < 25) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        return real(file, options);
    });
    assert.equal(PARAMS.read(), 'Ours');
});

test('at most 3 copies of one file are kept, the newest ones, also inside one second and after the clock was put back', async (t) => {
    clear();
    fs.writeFileSync(at('parametersConfig.damaged-notes.json'), 'a file of somebody else');
    fs.writeFileSync(at('sixteenLetters01.damaged-20260101-000000.json'), 'the copy of another file with a name of the same length');
    const kept = () => copiesOf(PARAMS.name).filter((f) => /damaged-\d/.test(f)).map((f) => fs.readFileSync(at(f), 'utf8')).sort();
    const damageAndSave = async (text) => {
        fs.writeFileSync(at(PARAMS.name), text);
        assert.equal(await quiet(() => PARAMS.save('x')), true);
    };
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 23, 4, 20, 15) });
    for (const n of [1, 2, 3, 4, 5]) await damageAndSave(`{"damage ${n}`);
    assert.deepEqual(kept(), ['{"damage 3', '{"damage 4', '{"damage 5'], 'five in the same second');
    t.mock.timers.setTime(new Date(2026, 11, 20, 1, 0, 0).getTime());
    await damageAndSave('{"damage 6');
    assert.deepEqual(kept(), ['{"damage 4', '{"damage 5', '{"damage 6'], 'the copy just made stays, although its time is the oldest');
    assert.ok(copiesOf(PARAMS.name).includes('parametersConfig.damaged-20261220-010000.json'));
    // the same damage again (a save that is tried again) takes no place of a different one, and gets the new time
    t.mock.timers.setTime(new Date(2026, 11, 24, 9, 5, 7).getTime());
    await damageAndSave('{"damage 5');
    assert.deepEqual(kept(), ['{"damage 4', '{"damage 5', '{"damage 6']);
    assert.ok(copiesOf(PARAMS.name).includes('parametersConfig.damaged-20261224-090507.json'));
    assert.equal(fs.readFileSync(at('parametersConfig.damaged-notes.json'), 'utf8'), 'a file of somebody else');
    assert.ok(fs.existsSync(at('sixteenLetters01.damaged-20260101-000000.json')));
    // the copies of one file never count for another
    fs.writeFileSync(at(MAIL.name), '{"mail');
    await quiet(() => MAIL.save('a@example.com'));
    assert.equal(kept().length, 3);
    assert.equal(copiesOf(MAIL.name).length, 1);
});

test('no log line, answer or System Health text holds a word of a damaged file', async () => {
    const SECRET = 'MADEUP-SECRET-1';
    // the reason such a check is needed: the text of a JSON error quotes the file
    assert.throws(() => JSON.parse(`{"pass":${SECRET}"}`), (error) => error.message.includes('MADEUP'));
    for (const store of STORES) {
        for (const text of [`{"pass":${SECRET}"}`, `{"pass":"${SECRET}"`, `"${SECRET}"`, store.name === 'pledge-topics.json' ? `{"a":"${SECRET}"}` : `["${SECRET}"]`]) {
            clear();
            fs.writeFileSync(at(store.name), text);
            const answers = [];
            const { lines } = await logOf(async () => {
                answers.push(await store.read(), settingsFile.problems());
                if (store === MAIL) {
                    answers.push(await send(adminRoutes, 'GET', '/email-config'), await send(emailRoutes, 'GET', '/status'), await send(emailRoutes, 'GET', '/preview'));
                    answers.push(await require('../../backend/features/email/service').reloadEmailService().catch((error) => error.message));
                    answers.push(await send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', gmail: { user: 'u', pass: '********' } }));
                }
                await store.save('New');
                answers.push(settingsFile.problems());
            });
            assert.ok(lines.length > 0, `${store.name}: the damage was logged`);
            for (const line of [...lines, JSON.stringify(answers)]) assert.ok(!line.includes('MADEUP'), `${store.name}, ${text.length} characters: ${line.replaceAll(SECRET, '(the secret)').slice(0, 200)}`);
        }
    }
});

test('a damaged file is told once in the log, with its name, and again when it is damaged again', async () => {
    clear();
    await quiet(() => PARAMS.save('Ours'));
    const good = fs.readFileSync(at(PARAMS.name));
    PARAMS.read();
    fs.writeFileSync(at(PARAMS.name), '{"cut');
    const first = await logOf(() => { for (let i = 0; i < 20; i++) PARAMS.read(); });
    assert.deepEqual(first.lines, [`⚠️ parametersConfig.json could not be read: it is cut off or damaged. The kiosk goes on with the settings it read last. After a restart it uses the built in ones.${CLEAN_UP}`]);
    fs.writeFileSync(at(PARAMS.name), good);
    assert.equal(PARAMS.read(), 'Ours');
    fs.writeFileSync(at(PARAMS.name), '{"cut again');
    const second = await logOf(() => { for (let i = 0; i < 20; i++) PARAMS.read(); });
    assert.equal(second.lines.length, 1);
    const save = await logOf(() => PARAMS.save('New'));
    assert.match(save.lines[0], /^⚠️ The damaged parametersConfig\.json was copied to parametersConfig\.damaged-\d{8}-\d{6}\.json before the new settings were saved\.$/);
});

test('System Health tells what is damaged now, then for 7 days which copy was kept, and never both', async (t) => {
    clear();
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 23, 4, 20, 15) });
    for (const store of STORES) await quiet(() => store.save('Ours'));
    assert.deepEqual(settingsFile.problems(), [], 'nothing is said about files that are fine');
    fs.writeFileSync(at(PARAMS.name), '{"cut');
    fs.writeFileSync(at(MAIL.name), '');
    assert.deepEqual(settingsFile.problems(), [
        { name: 'parametersConfig.json', text: `The kiosk settings file (parametersConfig.json) could not be read: it is cut off or damaged. The kiosk goes on with the settings it read last. After a restart it uses the built in ones.${CLEAN_UP} The damaged file is still there, and a copy of it is kept when Kiosk Settings are saved again.` },
        { name: 'emailConfig.json', text: 'The mail account file (emailConfig.json) could not be read: it is cut off or damaged. After a restart the kiosk has no mail login until the account is entered again on the Mail Account page. The damaged file is still there, and a copy of it is kept when these settings are saved again.' }
    ]);
    await quiet(() => PARAMS.save('New'));
    await quiet(() => MAIL.save('a@example.com'));
    const after = settingsFile.problems();
    assert.equal(after.length, 2, 'a save does not make the damage disappear unseen');
    assert.match(after[0].text, /^The kiosk settings file \(parametersConfig\.json\) was damaged\. A copy of it was kept on 23 Dec 2026,? (at )?4:20.am, just before a save: parametersConfig\.damaged-20261223-042015\.json in the data folder of the kiosk\. Check the kiosk and tree settings: some may be back to the built in ones\. This line goes away 7 days after the copy was made\.$/);
    assert.match(after[1].text, /Check the mail account and send a test email\./);
    const day = 24 * 60 * 60 * 1000;
    assert.equal(settingsFile.problems(new Date(Date.now() + 7 * day)).length, 2);
    assert.equal(settingsFile.problems(new Date(Date.now() + 7 * day + 1000)).length, 0);
    assert.equal(settingsFile.problems(new Date(Date.now() - 30 * day)).length, 2, 'a clock that was put back hides nothing');
    fs.writeFileSync(at(PARAMS.name), '{"cut again');
    const again = settingsFile.problems().filter((p) => p.name === PARAMS.name);
    assert.equal(again.length, 1);
    assert.match(again[0].text, /cut off or damaged\. .* The damaged file is still there/);
});

test('the words for staff are plain: no dashes, no AI and no promise about what was lost', () => {
    clear();
    for (const store of STORES) fs.writeFileSync(at(store.name), '');
    const texts = settingsFile.problems().map((p) => p.text);
    for (const store of STORES) { fs.rmSync(at(store.name)); settingsFile.open(store.name).entry.seen = true; }
    texts.push(...settingsFile.problems().map((p) => p.text));
    for (const store of STORES) fs.writeFileSync(at(store.name.replace('.json', '.good-29991231-000000.json')), '');
    for (const store of STORES) settingsFile.open(store.name).entry.seen = false;
    texts.push(...settingsFile.problems().map((p) => p.text));
    assert.equal(texts.length, 15);
    for (const text of texts) {
        assert.doesNotMatch(text, /[\u2010-\u2015]|undefined|\bnull\b|\bparse|nothing (is|was) lost/i, text);
        for (const sentence of text.split(/\. /)) assert.ok(sentence.split(' ').length <= 26, sentence);
    }
});

test('a mail account file that cannot be read is told as that, not as "no account", and the old login is never shown', async () => {
    clear();
    const service = require('../../backend/features/email/service');
    await quiet(() => MAIL.save('kiosk@example.com'));
    assert.equal(await quiet(() => service.reloadEmailService()), true);
    fs.writeFileSync(at(MAIL.name), '{"provider":"outlook","outlook":{"user":"x"');
    await quiet(async () => {
        await assert.rejects(service.reloadEmailService(), /^Error: The mail account file \(emailConfig\.json\) could not be read: it is cut off or damaged\./);
        const { status } = (await send(emailRoutes, 'GET', '/status')).body;
        assert.match(status.problem, /^The mail account file \(emailConfig\.json\) could not be read: it is cut off or damaged\./);
        assert.equal(email.getEmailConfig().provider, '', 'which provider it was is not known');
        // the page sends its masked password back: without the old one there is nothing to keep, so it asks for it
        const masked = await send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', senderEmail: 'new@example.com', gmail: { user: 'u', pass: '********' } });
        assert.equal(masked.status, 409);
        assert.match(masked.body.error, /^Not saved\. The mail account file \(emailConfig\.json\) could not be read: .* To save the account new, type its password too\.$/);
        assert.deepEqual(copiesOf(MAIL.name), [], 'nothing was saved, so nothing was copied');
        const saved = await send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', senderEmail: 'new@example.com', gmail: { user: 'u', pass: 'made-up' } });
        assert.equal(saved.body.success, true);
        assert.equal((await send(emailRoutes, 'GET', '/status')).body.status.problem, null);
    });
    assert.equal(copiesOf(MAIL.name).length, 1);
});

test('a new mail account and a VIP added or removed each leave one line in Audit Logs, without the account or the name', async () => {
    clear();
    const rows = () => asked.filter((q) => /INSERT INTO audit_logs/.test(q.sql)).map((q) => q.params);
    const during = async (work) => { asked.length = 0; const result = await quiet(work); return { result, rows: rows() }; };
    const account = { provider: 'gmail', senderEmail: 'sender@example.com', gmail: { user: 'made-up-login', pass: 'made-up-pass' } };
    const mailSaved = await during(() => send(adminRoutes, 'PUT', '/email-config', account));
    assert.equal(mailSaved.result.body.success, true);
    assert.deepEqual(mailSaved.rows, [['EMAIL_CONFIG_UPDATED', 'tester', 'config:mail-account', null, '127.0.0.1', 'unit test']]);
    const refused = await during(() => send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', gmail: { user: '' } }));
    assert.equal(refused.result.status, 400);
    assert.deepEqual(refused.rows, [], 'a save that was refused changed nothing');
    const added = await during(() => send(adminRoutes, 'POST', '/vips', { name: 'Made Up Guest' }));
    assert.equal(added.result.body.success, true);
    assert.deepEqual(added.rows, [['ADD_VIP', 'tester', 'vip', 41, '127.0.0.1', 'unit test']]);
    const removed = await during(() => send(adminRoutes, 'DELETE', '/vips/Made%20Up%20Guest'));
    assert.equal(removed.result.body.success, true);
    assert.deepEqual(removed.rows, [['DELETE_VIP', 'tester', 'vip', null, '127.0.0.1', 'unit test']]);
    try {
        outcome = { error: null, changes: 0 };
        const nobody = await during(() => send(adminRoutes, 'DELETE', '/vips/Nobody%20Here'));
        assert.deepEqual([nobody.result.status, nobody.rows], [404, []], 'nobody was removed');
        outcome = { error: Object.assign(new Error('made up'), { code: 'ER_DUP_ENTRY' }), changes: 0 };
        const twice = await during(() => send(adminRoutes, 'POST', '/vips', { name: 'Made Up Guest' }));
        assert.deepEqual([twice.result.status, twice.rows], [409, []], 'nobody was added');
    } finally { outcome = { error: null, changes: 1 }; }
    // the sentences the Audit Logs page shows for them
    const page = vm.createContext({});
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/audit.js'), 'utf8');
    vm.runInContext(`${source.slice(source.indexOf('const AUDIT_SENTENCES'), source.indexOf('};', source.indexOf('const AUDIT_NAMES')) + 2)}\n${/function auditTargetText[\s\S]*?\n\}/.exec(source)[0]}\n${/function auditSentence[\s\S]*?\n\}/.exec(source)[0]}`, page);
    const say = (action, id = null) => vm.runInContext(`auditSentence(${JSON.stringify({ action, target_type: 'vip', target_id: id })}).text`, page);
    assert.deepEqual([say('EMAIL_CONFIG_UPDATED'), say('ADD_VIP', 41), say('DELETE_VIP')], ['changed the mail account', 'added VIP #41', 'removed a VIP']);
});

const put = (body) => quiet(() => send(adminRoutes, 'PUT', '/email-config', body));
const gmail = (pass, sender = 'new@example.com') => ({ provider: 'gmail', senderEmail: sender, gmail: { user: 'made-up-login', pass } });
const failure = (code, extra) => async () => { throw Object.assign(new Error('535 made-up-login made-up-typo'), { code, ...extra }); };
test.afterEach(() => { mailServer = async () => true; });

test('a login the mail server does not accept is not saved, and the page says why without quoting the server', async () => {
    clear();
    const service = require('../../backend/features/email/service');
    await quiet(() => MAIL.save('kiosk@example.com'));
    await quiet(() => service.reloadEmailService());
    const ours = fs.readFileSync(at(MAIL.name));
    asked.length = 0;
    const REFUSED = /^Not saved: the mail server refused this login\./;
    const FAILED = /^The sign in to the mail server did not work( \([A-Z]+\))?, so nothing was saved\. Check the internet, or try again later\.$/;
    for (const [answer, words] of [
        [failure('EAUTH', { responseCode: 535 }), REFUSED], [failure('EAUTH'), REFUSED], [failure('ENOAUTH'), REFUSED],
        [failure('ECONNECTION'), FAILED], [failure('EAUTH', { responseCode: 454 }), FAILED], [failure('made-up-typo'), FAILED], [failure(undefined), FAILED]
    ]) {
        mailServer = answer;
        loginsAsked.length = closed = 0;
        const { status, body } = await put(gmail('made-up-typo'));
        assert.deepEqual([status, body.success], [400, false]);
        assert.match(body.error, words);
        assert.doesNotMatch(body.error, /made-up|535/);
        assert.deepEqual(loginsAsked.map((options) => options.auth), [{ user: 'made-up-login', pass: 'made-up-typo' }], 'the new login was tried');
        assert.equal(closed, 1, 'and its connection is closed');
        assert.ok(fs.readFileSync(at(MAIL.name)).equals(ours), 'the old account is still in the file');
    }
    assert.equal(asked.filter((q) => /INSERT INTO audit_logs/.test(q.sql)).length, 0);
    mailServer = async () => true;
    const { status, body: { success, message, config, ...more } } = await put(gmail('made-up-new'));
    assert.deepEqual([status, success, message, config.gmail, Object.keys(more)], [200, true, 'Saved. The mail server accepted the settings.', { user: 'made-up-login', pass: '********' }, ['sign', 'by', 'problem']]);
    assert.equal(email.getEmailConfig().gmail.pass, 'made-up-new');
});

test('a mail server that never answers holds a save up for 15 seconds, and the library has its own shorter limits', async (t) => {
    clear();
    mailServer = () => new Promise(() => {});
    loginsAsked.length = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let result;
    const saving = put(gmail('made-up-new')).then((r) => { result = r; });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
    await settle();
    t.mock.timers.tick(14999);
    await settle();
    assert.equal(result, undefined);
    t.mock.timers.tick(1);
    await saving;
    assert.match(result.body.error, /did not work \(ETIMEDOUT\)/);
    assert.ok(!fs.existsSync(at(MAIL.name)));
    const [options] = loginsAsked;
    for (const limit of ['connectionTimeout', 'dnsTimeout', 'greetingTimeout', 'socketTimeout']) assert.equal(options[limit], 10000, limit);
});

test('two saves of the mail account at the same moment: the later one does not undo the first', async () => {
    clear();
    await quiet(() => MAIL.save('kiosk@example.com'));
    const waiting = [];
    mailServer = () => new Promise((resolve) => waiting.push(resolve));
    const until = async (n) => { for (let i = 0; i < 1000 && waiting.length < n; i++) await new Promise(setImmediate); assert.equal(waiting.length, n, 'both logins are checked'); };
    const both = async (a, b) => { waiting.length = 0; const saves = [put(a), put(b)]; await until(2); waiting[1](); const second = await saves[1]; waiting[0](); return [await saves[0], second]; };
    const [slow, quick] = await both(gmail('made-up-1', 'one@example.com'), gmail('made-up-2', 'two@example.com'));
    assert.deepEqual([quick.status, slow.status], [200, 409]);
    assert.match(slow.body.error, /^Not saved: the mail account was changed after this page had read it\.$/);
    assert.equal(MAIL.read(), 'two@example.com');
    const same = await both(gmail('made-up-3'), gmail('made-up-3')); // a double click on Save
    assert.deepEqual(same.map((r) => r.status), [200, 200]);
});

test('the saved password is not sent to another mail server until it is typed again', async () => {
    clear();
    const custom = (host, pass, port = 587) => ({ provider: 'custom', senderEmail: 'kiosk@example.com', custom: { host, port, user: 'made-up-login', pass } });
    assert.equal((await put(custom('mail.example.com', 'made-up-pass'))).status, 200);
    loginsAsked.length = 0;
    for (const pass of ['********', '', undefined]) {
        const { status, body } = await put(custom('other.example.com', pass));
        assert.deepEqual([status, body.error], [400, 'Not saved: the mail server is a different one now, so type its password again.']);
    }
    assert.equal(loginsAsked.length, 0);
    assert.equal((await put(custom('Mail.example.com ', '********', 465))).status, 200, 'the same server at another port');
    assert.equal((await put(custom('other.example.com', 'made-up-new'))).status, 200);
    assert.equal(email.getEmailConfig().custom.host, 'other.example.com');
    const incomplete = custom('other.example.com', 'made-up-new');
    incomplete.custom.user = '';
    mailServer = failure('ECONNECTION');
    assert.equal((await put(custom('other.example.com', 'made-up-new'))).body.error,
        'The sign in to the mail server did not work (ECONNECTION), so nothing was saved. Check the server name, the port and the secure setting, and then the internet, or try again later.');
    assert.deepEqual(await put(incomplete), { status: 400, body: { success: false, error: 'Not saved: Custom config missing host/port/user/pass' } });
});

test('a mail account the mail service refuses is taken back, and one that could not be taken back is a change', async (t) => {
    clear();
    const service = require('../../backend/features/email/service');
    const body = { provider: 'gmail', senderEmail: 'other@example.com', gmail: { user: 'u', pass: 'made-up' } };
    const audits = () => asked.filter((q) => /INSERT INTO audit_logs/.test(q.sql)).length;
    const put = () => quiet(() => send(adminRoutes, 'PUT', '/email-config', body));
    const problem = async () => (await quiet(() => send(emailRoutes, 'GET', '/status'))).body.status.problem;
    t.mock.method(service, 'reloadEmailService', async () => { throw new Error('refused'); });
    asked.length = 0;
    assert.match((await put()).body.error, /^Not saved/);
    assert.ok(!fs.existsSync(at(MAIL.name)), 'there was no account before, so there is none now');
    assert.deepEqual([await problem(), email.getEmailConfig().provider], [null, 'gmail']);
    await quiet(() => MAIL.save('kiosk@example.com'));
    assert.match((await put()).body.error, /^Not saved/);
    assert.equal(MAIL.read(), 'kiosk@example.com');
    // a damaged file comes back byte for byte, so the page never says that no account was set up
    fs.writeFileSync(at(MAIL.name), '{"cut');
    assert.match((await put()).body.error, /^Not saved/);
    assert.equal(fs.readFileSync(at(MAIL.name), 'utf8'), '{"cut');
    assert.match(await problem(), /cut off or damaged/);
    assert.deepEqual([copiesOf(MAIL.name), audits()], [[], 0], 'the damaged file is back, so no copy of it is needed');
    await quiet(() => MAIL.save('kiosk@example.com'));
    const real = fs.renameSync;
    let saved = false; // a virus scanner can really hold the file for a moment: that try is not the save yet
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (saved) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${to}'`), { code: 'EPERM', syscall: 'rename' });
        real(from, to);
        saved = true;
    });
    const stays = await put();
    assert.deepEqual([stays.status, stays.body.error], [500, 'The mail account file could not be put back to the one from before, because another program has it open. Try again in a minute. The new settings stay saved. The next email uses them, once the file can be read.']);
    assert.equal(MAIL.read(), 'other@example.com');
    assert.equal(audits(), 1);
});

test('the System Health answer carries the settings files beside the checks, and no check changes for them', async (t) => {
    clear();
    const checks = require('../../backend/features/health/checks');
    const health = { checkedAt: new Date().toISOString(), overall: 'ok', counts: { ok: 1, warn: 0, down: 0, unknown: 0 }, checks: [{ key: 'server', status: 'ok' }] };
    t.mock.method(checks, 'runAll', async () => health);
    const healthRoutes = require('../../backend/features/health/routes');
    fs.writeFileSync(at(PARAMS.name), '{"cut');
    const { body } = await send(healthRoutes, 'GET', '/');
    assert.deepEqual(body.health.settingsFiles.map((f) => f.name), ['parametersConfig.json']);
    assert.deepEqual([body.health.overall, body.health.counts, body.health.checks], [health.overall, health.counts, health.checks]);
});

test('the status line of System Health never says all is healthy while a settings file needs a look', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/health.js'), 'utf8');
    const shown = (health) => {
        const page = vm.createContext({ healthLast: { checkedAt: '2026-12-23T00:00:00Z', ...health }, healthError: null, document: { getElementById: () => null },
            healthCardKeys: () => ['server', 'disk'], setHealthStatus: (...args) => { page.said = args; } });
        vm.runInContext(`${/const healthWarnings = .*/.exec(source)[0]}\n${/function renderHealthSummary[\s\S]*?\n\}/.exec(source)[0]}\nrenderHealthSummary();`, page);
        return page.said.slice(0, 3);
    };
    const both = (a, b) => [{ key: 'server', status: a }, { key: 'disk', status: b }];
    const file = { name: 'a.json', text: 'The file could not be read.' };
    assert.deepEqual(shown({ checks: both('ok', 'ok') }), ['ok', 'All checks healthy', 'All 2 checks on this page are healthy.']);
    assert.deepEqual(shown({ checks: both('ok', 'ok'), settingsFiles: [] }), ['ok', 'All checks healthy', 'All 2 checks on this page are healthy.']);
    assert.deepEqual(shown({ checks: both('ok', 'ok'), settingsFiles: [file] }), ['warn', '1 settings file needs a look', 'The file could not be read. All 2 checks on this page are healthy.']);
    assert.deepEqual(shown({ checks: both('ok', 'ok'), settingsFiles: [file, file] }).slice(0, 2), ['warn', '2 settings files need a look']);
    assert.deepEqual(shown({ checks: both('warn', 'ok'), settingsFiles: [file] }).slice(0, 2), ['warn', '1 check needs a look']);
    const down = shown({ checks: both('down', 'ok'), settingsFiles: [file] });
    assert.deepEqual(down.slice(0, 2), ['down', '1 check is down']);
    assert.match(down[2], /^The file could not be read\. 1 healthy, 1 down\./);
});

test('a save keeps trying while the other server reads the file, and gives up without leaving a temp file', (t) => {
    clear();
    const file = at('any.json');
    fs.writeFileSync(file, '{"v":0}');
    const real = fs.renameSync;
    let refusals = 30, tries = 0; // a try that Windows itself refuses is not counted
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (refusals > 0) { refusals--; tries++; throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); }
        real(from, to);
        tries++;
    });
    writeJsonAtomic(file, { v: 1 });
    assert.equal(tries, 31);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 1 });
    refusals = Infinity;
    const started = Date.now();
    assert.throws(() => writeJsonAtomic(file, { v: 2 }), { code: 'EPERM' });
    assert.ok(Date.now() - started < 3000, 'it does not hold the server up for long');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 1 });
    assert.deepEqual(fs.readdirSync(DIR), ['any.json']);
});

test('a settings save is on the disk before it takes the place of the old file', async (t) => {
    clear();
    const steps = [];
    const realWrite = fs.writeFileSync;
    const realRename = fs.renameSync;
    t.mock.method(fs, 'writeFileSync', (file, data, options) => { steps.push([path.basename(String(file)).replace(/\d+/g, 'N'), options.flush, options.mode]); realWrite(file, data, options); });
    // Windows can refuse it for a moment, for example while a virus scanner has the file open. The save then tries again, so only the one that worked counts
    t.mock.method(fs, 'renameSync', (from, to) => { realRename(from, to); steps.push(['rename', path.basename(to)]); });
    realWrite(at(PARAMS.name), '{"cut');
    await quiet(() => PARAMS.save('New'));
    // the copy is for this account only: it can hold a login (Windows ignores the mode, the folder's own rights count there)
    assert.deepEqual(steps, [['parametersConfig.damaged-N-N.json', true, 0o600], ['parametersConfig.json.N.tmp', true, undefined], ['rename', 'parametersConfig.json']]);
});

test('two saves right after a damaged file both work, and the second makes no copy', async () => {
    clear();
    fs.writeFileSync(at(MAIL.name), '{"cut');
    assert.equal(await quiet(MAIL.read), MAIL.builtIn);
    assert.equal(await quiet(() => MAIL.save('one@example.com')), true);
    assert.equal(await quiet(() => MAIL.save('two@example.com')), true);
    assert.equal(MAIL.read(), 'two@example.com');
    assert.equal(copiesOf(MAIL.name).length, 1);
});

test('a save refused while the file is held asks for a new load when the page may show the built in settings', async (t) => {
    clear();
    await quiet(() => PARAMS.save('Ours'));
    const save = () => quiet(() => { try { settingsFile.open(PARAMS.name).save({}); return 'saved'; } catch (error) { return error.message; } });
    const real = fs.readFileSync;
    const held = t.mock.method(fs, 'readFileSync', (file, options) => {
        if (String(file) === at(PARAMS.name)) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        return real(file, options);
    });
    const why = 'The kiosk settings file could not be saved, because another program has it open.';
    const loadAgain = 'Load the page again in a minute and check the settings before you save.';
    assert.equal(await save(), `${why} Try again in a minute.`);
    neverRead();
    await quiet(PARAMS.read);
    assert.equal(await save(), `${why} ${loadAgain}`);
    held.mock.restore();
    assert.equal(await quiet(PARAMS.read), 'Ours', 'another page sees the real settings by now');
    t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' }); });
    assert.equal(await save(), `${why} ${loadAgain} The old settings are still there.`);
    assert.deepEqual([fs.readdirSync(DIR), settingsFile.problems()], [[PARAMS.name], []], 'nothing was saved, so there is no copy to tell of');
});

test('a refused mail account after a moment in which the file was held leaves no copy and no line, and the next save makes one', async (t) => {
    clear();
    await quiet(() => MAIL.save('kiosk@example.com'));
    const ours = fs.readFileSync(at(MAIL.name));
    const read = t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('EBUSY: made up'), { code: 'EBUSY' }); });
    assert.equal(await quiet(MAIL.read), '');
    read.mock.restore();
    assert.equal(MAIL.read(), 'kiosk@example.com');
    const service = require('../../backend/features/email/service');
    const reload = t.mock.method(service, 'reloadEmailService', async () => { throw new Error('refused'); });
    const put = () => quiet(() => send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', senderEmail: 'other@example.com', gmail: { user: 'u', pass: 'made-up' } }));
    assert.match((await put()).body.error, /^Not saved/);
    assert.deepEqual([fs.readFileSync(at(MAIL.name)).equals(ours), goodCopies(MAIL.name), settingsFile.problems()], [true, [], []]);
    reload.mock.mockImplementation(async () => {});
    assert.equal((await put()).status, 200);
    assert.equal(goodCopies(MAIL.name).length, 1, 'the page may still have shown an empty account');
    assert.ok(fs.readFileSync(at(goodCopies(MAIL.name)[0])).equals(ours));
});

test('a server that stopped in the middle of a save leaves no login behind: the next start removes its temp file', async (t) => {
    clear();
    const core = path.join(__dirname, '../../backend/core');
    const start = () => { // a new server: nothing of this file is open yet
        const file = require.resolve('../../backend/core/settingsFile');
        const kept = require.cache[file];
        delete require.cache[file];
        try { return require(file).open(MAIL.name); } finally { require.cache[file] = kept; }
    };
    const age = (name, ms) => { const at0 = new Date(Date.now() - ms); fs.utimesSync(at(name), at0, at0); };
    const temps = () => fs.readdirSync(DIR).filter((name) => name.includes('.tmp')).sort();
    // a real process that ends between the write and the rename, over the account that was saved before
    await quiet(() => MAIL.save('kiosk@example.com'));
    const code = `const fs = require('fs'); require(process.argv[1] + '/paths').dataFile = (name) => process.argv[2] + '/' + name;
        fs.renameSync = () => process.exit(7); require(process.argv[1] + '/settingsFile').open('emailConfig.json').save({ provider: 'gmail' });`;
    const child = spawn(process.execPath, ['-e', code, core, DIR], { stdio: 'ignore' });
    assert.equal(await new Promise((done) => child.on('exit', done)), 7);
    assert.deepEqual(temps(), [`emailConfig.json.${child.pid}.tmp`]);
    start();
    assert.equal(temps().length, 1, 'it is a moment old: the other server may be saving right now');
    age(temps()[0], 6000);
    // names that are not from a save, and the temp file of another settings file
    const others = ['emailConfig.json.old.tmp', 'emailConfig.json.12.tmp.bak', 'emailConfig.json.tmp', 'form-ui.json.12.tmp', 'otherConfig.json.12.tmp', 'xemailConfig.json.12.tmp'];
    for (const name of others) { fs.writeFileSync(at(name), 'x'); age(name, 6000); }
    fs.mkdirSync(at('emailConfig.json.11.tmp')); // cannot be removed as a file: the next one still goes
    age('emailConfig.json.11.tmp', 6000);
    const store = start();
    assert.deepEqual(temps(), ['emailConfig.json.11.tmp', ...others].sort());
    assert.equal(store.read().senderEmail, 'kiosk@example.com');
    fs.rmSync(DIR, { recursive: true });
    assert.equal(start().read(), null, 'a new kiosk without a data folder starts');
});

test('a refused save says why in words for staff, and only the log holds the code', async (t) => {
    const held = 'another program has it open. Try again in a minute.';
    let fail = null;
    const real = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (fail) throw Object.assign(new Error(`${fail}: made up, rename '${to}'`), { code: fail, syscall: 'rename' });
        real(from, to);
    });
    for (const [code, why] of [['EPERM', held], ['EBUSY', held], ['ENOSPC', 'the disk is full.'], ['ENOENT', 'Windows did not allow it.']]) {
        for (const old of ['good', 'damaged']) {
            clear();
            fail = null;
            await quiet(() => MAIL.save('ours@example.com'));
            if (old === 'damaged') fs.writeFileSync(at(MAIL.name), '{"cut');
            const before = fs.readFileSync(at(MAIL.name));
            fail = code;
            const { lines, result } = await logOf(() => send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', gmail: { user: 'u', pass: 'made-up' } }));
            assert.deepEqual([result.status, result.body.error], [500, `The mail account file could not be saved, because ${why}${old === 'good' ? ' The old settings are still there.' : ''}`]);
            assert.ok(lines.includes(`⚠️ emailConfig.json was not changed (${code}).`), lines.join('\n'));
            assert.deepEqual(fs.readFileSync(at(MAIL.name)), before);
            assert.deepEqual(fs.readdirSync(DIR), [MAIL.name], 'no copy is left of a save that never happened');
        }
    }
});

test('a save over a held file gives up after about 300 ms, and over a read only file at once', async (t) => {
    clear();
    await quiet(() => PARAMS.save('Ours'));
    const save = () => quiet(() => { try { settingsFile.open(PARAMS.name).save({}); return 'saved'; } catch (error) { return error.message; } });
    const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' }); });
    const from = performance.now();
    assert.match(await save(), /another program has it open/);
    const ms = performance.now() - from;
    assert.ok(ms >= 290 && ms < 900, `${Math.round(ms)} ms, while every visitor waits`);
    const tries = rename.mock.callCount();
    const real = fs.accessSync;
    t.mock.method(fs, 'accessSync', (file, mode) => {
        if (String(file) === at(PARAMS.name) && mode === fs.constants.W_OK) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        return real(file, mode);
    });
    assert.equal(await save(), 'The kiosk settings file could not be saved, because it is set to read only.');
    assert.equal(rename.mock.callCount(), tries, 'no try at all, so no wait');
    assert.equal(PARAMS.read(), 'Ours');
    assert.deepEqual(fs.readdirSync(DIR), [PARAMS.name]);
});

test('a refused save does not block the save after it', async (t) => {
    clear();
    await quiet(() => MAIL.save('ours@example.com'));
    const good = fs.readFileSync(at(MAIL.name));
    fs.writeFileSync(at(MAIL.name), '{"cut');
    await quiet(MAIL.read);
    fs.writeFileSync(at(MAIL.name), good); // put back by hand, after the page was opened
    await quiet(async () => {
        assert.throws(() => email.saveEmailConfig({ provider: 'gmail' }), /^Error: The mail account file can be read again only now, so nothing was saved over it\./);
        assert.deepEqual(fs.readFileSync(at(MAIL.name)), good);
        assert.equal(await MAIL.save('new@example.com'), true);
    });
});

test('a mail account file that is free again right after the read is still not told as "no account"', async (t) => {
    clear();
    await quiet(() => MAIL.save('ours@example.com'));
    MAIL.read();
    const real = fs.readFileSync;
    let tries = 0;
    t.mock.method(fs, 'readFileSync', (file, options) => {
        if (String(file) === at(MAIL.name) && ++tries <= 5) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        return real(file, options);
    });
    const { result } = await logOf(() => email.getEmailConfig());
    assert.equal(tries, 5, 'the read gave up');
    assert.equal(result.provider, '');
    assert.equal(email.getEmailConfig().senderEmail, 'ours@example.com');
});

test('a file that stays held costs every later read one try, not a wait', async (t) => {
    clear();
    await quiet(() => PARAMS.save('Ours'));
    PARAMS.read();
    const real = fs.readFileSync;
    let tries = 0;
    t.mock.method(fs, 'readFileSync', (file, options) => {
        if (String(file) === at(PARAMS.name)) { tries++; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); }
        return real(file, options);
    });
    const { lines } = await logOf(() => { PARAMS.read(); tries = 0; PARAMS.read(); PARAMS.read(); });
    assert.equal(tries, 2);
    assert.deepEqual(lines, [`⚠️ parametersConfig.json could not be opened just now (EBUSY). The kiosk goes on with the settings it read last until it opens again.${CLEAN_UP}`]);
});

test('an old copy that another program holds does not stop a save', async (t) => {
    clear();
    for (const n of ['20261201-000000', '20261202-000000', '20261203-000000']) fs.writeFileSync(at(`parametersConfig.damaged-${n}.json`), n);
    fs.writeFileSync(at(PARAMS.name), '{"cut');
    const hold = (real) => (file, ...rest) => {
        if (String(file).includes('20261201')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        return real(file, ...rest);
    };
    t.mock.method(fs, 'readFileSync', hold(fs.readFileSync));
    const unlink = t.mock.method(fs, 'unlinkSync', hold(fs.unlinkSync));
    assert.equal(await quiet(() => PARAMS.save('New')), true);
    assert.equal(unlink.mock.callCount(), 1, 'it tried to remove the oldest copy');
    assert.equal(PARAMS.read(), 'New');
});

test('a copy the other server made under the same name is never written over', async (t) => {
    clear();
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 23, 4, 20, 15) });
    fs.writeFileSync(at(PARAMS.name), '{"ours');
    // it appears after this server listed the copies and before it writes its own
    const real = fs.readdirSync;
    const list = t.mock.method(fs, 'readdirSync', (dir, ...rest) => {
        const names = real(dir, ...rest);
        fs.writeFileSync(at('parametersConfig.damaged-20261223-042015.json'), '{"theirs');
        return names;
    });
    assert.equal(await quiet(() => PARAMS.save('New')), true);
    list.mock.restore();
    assert.deepEqual(copiesOf(PARAMS.name).map((f) => [f, fs.readFileSync(at(f), 'utf8')]).sort(), [
        ['parametersConfig.damaged-20261223-042015-2.json', '{"ours'], ['parametersConfig.damaged-20261223-042015.json', '{"theirs']
    ]);
});

test('the Email page says that the saved account cannot be read before it says that no account is set up', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/email.js'), 'utf8');
    let held;
    const shown = async (status) => {
        const page = vm.createContext({ document: { getElementById: () => null }, emailAgo: () => 'today', setEmailHealth: (...args) => { page.said = args; }, setEmailHeld: (held) => { page.held = held; },
            fetch: async () => ({ ok: true, json: async () => ({ success: true, status }) }), console });
        await vm.runInContext(`${/async function loadEmailHealth[\s\S]*?\n\}/.exec(source)[0]}\nloadEmailHealth();`, page);
        held = page.held;
        return page.said.slice(0, 3);
    };
    assert.deepEqual(await shown({ configured: false, state: { code: 'unreadable', status: 'warn', words: 'The saved mail account cannot be read' }, login: {}, problem: 'The file could not be read.' }), ['warn', 'The saved mail account cannot be read', 'The file could not be read.']);
    assert.deepEqual((await shown({ configured: false, state: { code: 'not-set-up', status: 'off', words: 'Mail is not set up' }, login: {}, problem: null })).slice(0, 2), ['muted', 'Mail is not set up']);
    const { status } = (await quiet(() => send(emailRoutes, 'GET', '/status'))).body;
    assert.deepEqual([typeof status.heldBack.known, status.heldBack.oneDevice], ['boolean', 225], 'the server says how many visitor emails were held back, or that it does not know');
    assert.deepEqual((await shown(status), held), status.heldBack, 'and the page is given it');
});

test('the data export skips every copy of an old file and every temp file, by the names they really get', async () => {
    clear();
    fs.writeFileSync(at(MAIL.name), '{"cut');
    await quiet(() => MAIL.save('a@example.com'));
    settingsFile.open(MAIL.name).entry.guessed = true;
    await quiet(() => MAIL.save('b@example.com'));
    const script = fs.readFileSync(path.join(__dirname, '../../scripts/install/package/Export-KioskData.ps1'), 'utf8');
    const list = /if \(\$pair\[0\] -eq 'backend\\data'\) \{ \$skip = @\('\/XF', ([^)]*)\) \}/.exec(script);
    assert.ok(list, 'the export has a list of names it leaves out of backend\\data');
    const patterns = [...list[1].matchAll(/'([^']+)'/g)].map((m) => new RegExp(`^${m[1].replace(/\./g, '\\.').replace(/\*/g, '.*')}$`));
    const skipped = (name) => patterns.some((re) => re.test(name));
    assert.match(script, /Invoke-Native 'robocopy\.exe' \(@\(\$src, .*\) \+ \$skip\)/, 'the list reaches the copy command');
    const copies = [...copiesOf(MAIL.name), ...goodCopies(MAIL.name)];
    assert.equal(copies.length, 2);
    for (const copy of copies) assert.ok(skipped(copy) && skipped(copy.replace('.json', '-2.json')), copy);
    assert.ok(skipped(`${MAIL.name}.${process.pid}.tmp`));
    for (const store of STORES) assert.ok(!skipped(store.name), store.name);
});

test('a settings file that disappears after this server read it is told like a damaged one', async () => {
    clear();
    for (const store of STORES) {
        await quiet(() => store.save('Ours'));
        settingsFile.open(store.name).entry.seen = false; // a server that only ever read the file
        await store.read();
        fs.rmSync(at(store.name));
    }
    const { lines } = await logOf(async () => { for (let i = 0; i < 3; i++) for (const store of STORES) assert.equal(await store.read(), whileBroken(store, 'Ours')); });
    assert.equal(email.getEmailConfig().provider, '');
    assert.equal(lines.length, 5, 'each file once');
    assert.deepEqual(lines.slice(0, 2), [
        `⚠️ parametersConfig.json is not there any more. The kiosk goes on with the settings it read last. After a restart it uses the built in ones.${CLEAN_UP}`,
        '⚠️ emailConfig.json is not there any more. After a restart the kiosk has no mail login until the account is entered again on the Mail Account page.'
    ]);
    assert.equal(settingsFile.problems()[0].text, `The kiosk settings file (parametersConfig.json) is not there any more. The kiosk goes on with the settings it read last. After a restart it uses the built in ones.${CLEAN_UP} Save Kiosk Settings again to make a new file.`);
    for (const store of STORES) assert.equal(await quiet(() => store.save('New')), true);
    assert.deepEqual(settingsFile.problems(), []);
    assert.deepEqual(fs.readdirSync(DIR).sort(), STORES.map((s) => s.name).sort(), 'there was nothing to copy');
});

test('a data folder that was removed does not stop System Health, and the next save makes it again', async () => {
    clear();
    await quiet(() => PARAMS.save('Ours'));
    fs.rmSync(DIR, { recursive: true, force: true });
    assert.deepEqual(settingsFile.problems().map((p) => p.name), [PARAMS.name]);
    assert.equal(await quiet(() => PARAMS.save('New')), true);
    assert.equal(PARAMS.read(), 'New');
});

test('a good file with the three extra bytes of Notepad in front is a good file', async () => {
    for (const store of STORES) {
        clear();
        await quiet(() => store.save('Ours'));
        fs.writeFileSync(at(store.name), Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), fs.readFileSync(at(store.name))]));
        assert.deepEqual(settingsFile.problems(), [], store.name);
        assert.equal(await store.read(), 'Ours', store.name);
        assert.equal(await quiet(() => store.save('New')), true, store.name);
        assert.deepEqual(copiesOf(store.name), [], store.name);
    }
});

test('a save is the first thing a server does with a good file: it works, without a copy', async () => {
    for (const store of STORES) {
        clear();
        await quiet(() => store.save('Ours'));
        Object.assign(settingsFile.open(store.name).entry, { last: null, told: null, seen: false });
        const { result } = await logOf(() => store.save('New'));
        assert.equal(result, true, store.name);
        assert.deepEqual(fs.readdirSync(DIR), [store.name]);
    }
});

test('each kind of copy has its own 3 places, and System Health tells the newest copy', async (t) => {
    clear();
    const good = ['20261201-000000', '20261202-000000', '20261203-000000'].map((n) => `parametersConfig.good-${n}.json`);
    for (const name of [...good, 'parametersConfig.damaged-20261130-000000.json']) fs.writeFileSync(at(name), name);
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 23, 4, 20, 15) });
    assert.deepEqual(settingsFile.problems(), [], 'copies from weeks ago are not told any more');
    fs.writeFileSync(at(PARAMS.name), '{"cut');
    assert.equal(await quiet(() => PARAMS.save('New')), true);
    assert.deepEqual(goodCopies(PARAMS.name), good);
    assert.deepEqual(copiesOf(PARAMS.name), ['parametersConfig.damaged-20261130-000000.json', 'parametersConfig.damaged-20261223-042015.json']);
    assert.match(settingsFile.problems()[0].text, /damaged-20261223-042015\.json/);
});

test('System Health says what staff can do: no page saves the pledge topics, and a restart does not come twice', async () => {
    clear();
    for (const name of ['pledge-topics.json', MAIL.name]) fs.writeFileSync(at(name), '{"cut');
    assert.deepEqual(settingsFile.problems().map((p) => p.text), [
        // this server never had a good file, so the login is gone already
        'The mail account file (emailConfig.json) could not be read: it is cut off or damaged. The kiosk has no mail login until the account is entered again on the Mail Account page. The damaged file is still there, and a copy of it is kept when these settings are saved again.',
        'The pledge topics file (pledge-topics.json) could not be read: it is cut off or damaged. The built in pledge topics are in use. No admin page can save the pledge topics, so ask the person who looks after the kiosk to put the file back.'
    ]);
});

test('the pledge topics have one reader: the pledge pages and the school report show the same list', async () => {
    const reportRoutes = require('../../backend/features/archive/exportRoutes');
    outcome.rows = [{ id: 1, name: 'Made Up', comment: 'I pledge to walk', metadata: '{"pledgeTopic":"climate-change"}', created_at: new Date(), like_count: 0 }];
    try {
        for (const [text, label] of [['[{"value":"climate-change","label":"Our climate"}]', 'Our climate'], ['[]', 'Climate Change'], ['[{"label":MADEUP-SECRET', 'Climate Change']]) {
            clear();
            fs.writeFileSync(at('pledge-topics.json'), text);
            const { lines, result } = await logOf(async () => [(await send(reportRoutes, 'GET', '/school-impact/csv')).body, (await send(pledgeRoutes, 'GET', '/topics')).body.topics[0].label]);
            assert.match(result[0], new RegExp(`"?${label}"?,"?1"?`), text);
            assert.equal(result[1], label);
            assert.ok(!lines.join('\n').includes('MADEUP'));
            assert.equal(fs.readFileSync(at('pledge-topics.json'), 'utf8'), text, 'reading changes nothing');
        }
    } finally { delete outcome.rows; }
});

test('the start screen of the kiosk shows what the admin page saved, and a damaged file is no error for a visitor', async () => {
    const kioskRoutes = require('../../backend/features/feedback/routes');
    const get = async () => { const { status, body } = await quiet(() => send(kioskRoutes, 'GET', '/form-ui')); return [status, body]; };
    const builtIn = { background: '', landingTitle: '', landingSubtitle: '', showLandingPageQRCode: false };
    clear();
    assert.deepEqual(await get(), [200, builtIn]);
    await quiet(() => FORM_UI.save('Our title'));
    assert.deepEqual(await get(), [200, { ...FORM, landingTitle: 'Our title' }]);
    fs.writeFileSync(at('form-ui.json'), '{"landingTitle":"Our ti');
    assert.deepEqual(await get(), [200, builtIn]);
});

test('a mail account file without some parts can be read and saved over, and no file means Gmail', async () => {
    clear();
    assert.equal(email.getSafeEmailConfig().provider, 'gmail');
    for (const text of ['{}', '{"provider":"gmail"}', '{"provider":null,"gmail":null,"custom":{"host":"mail.example.com"}}']) {
        fs.writeFileSync(at(MAIL.name), text);
        assert.deepEqual([email.getEmailConfig().provider, email.getEmailConfig().custom.port], ['gmail', 587], text);
        const { status, body } = await quiet(() => send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', gmail: { user: 'u', pass: 'made-up' } }));
        assert.deepEqual([status, body.success], [200, true], `${text}: ${body.error}`);
        assert.equal(email.getEmailConfig().gmail.user, 'u');
    }
});

test('the Email page is told about the read it shows, also when another page reads the file a moment later', async (t) => {
    clear();
    await quiet(() => MAIL.save('ours@example.com'));
    const real = fs.readFileSync;
    let tries = 0;
    t.mock.method(fs, 'readFileSync', (file, options) => {
        if (String(file) === at(MAIL.name) && ++tries <= 5) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        return real(file, options);
    });
    // the file is free again before the database answers
    outcome.first = () => MAIL.read();
    const { status } = (await quiet(() => send(emailRoutes, 'GET', '/status'))).body;
    delete outcome.first;
    assert.ok(tries > 5, 'the file was read again in between');
    assert.equal(status.configured, false);
    assert.match(status.problem, /^The mail account file \(emailConfig\.json\) could not be opened just now\./);
});

test('the pages are told why a save was refused, in the words for staff, and never the text of another error', async (t) => {
    const saves = [[PARAMS, 'kiosk settings', adminRoutes, '/parameters', { feedbackMessages: { thankYouTitle: 'New' } }],
        [PARAMS, 'kiosk settings', adminRoutes, '/parameters/feedbackMessages', { thankYouTitle: 'New' }],
        [FORM_UI, 'start screen text', adminRoutes, '/form-ui', { ...FORM, landingTitle: 'New' }],
        [STORES[4], 'pledge topics', pledgeRoutes, '/admin/topics', { topics: [{ value: 'one', label: 'New' }] }]];
    for (const [store, what, router, url, body] of saves) {
        clear();
        await quiet(() => store.save('Ours'));
        const put = async (error) => {
            const rename = t.mock.method(fs, 'renameSync', () => { throw error; });
            const answer = await quiet(() => send(router, 'PUT', url, body));
            rename.mock.restore();
            return [answer.status, answer.body.error];
        };
        assert.deepEqual(await put(Object.assign(new Error('EPERM: made up'), { code: 'EPERM', syscall: 'rename' })), [500, `The ${what} file could not be saved, because another program has it open. Try again in a minute. The old settings are still there.`], url);
        assert.equal((await quiet(() => send(router, 'PUT', url, body))).status, 200, `${url} works again`);
    }
    // the reason of an older save is never given for something else that failed
    clear();
    fs.mkdirSync(at(PARAMS.name));
    assert.equal(await quiet(() => PARAMS.save('New')), false);
    assert.match(parameters.saveProblem(), /^The kiosk settings file could not be saved/);
    assert.equal(parameters.updateCategory('constructor', {}), false);
    assert.equal(parameters.saveProblem(), null);
    // and the text of an error that is not from the settings file stays in the log
    assert.equal(await quiet(() => PARAMS.save('New')), false);
    assert.equal(await quiet(() => parameters.writeParametersConfig({ get contentSettings() { throw new Error('made up'); } })), false);
    assert.equal(parameters.saveProblem(), null);
    const broken = await quiet(() => send(adminRoutes, 'PUT', '/form-ui', null));
    assert.deepEqual([broken.status, broken.body.error], [500, 'Failed to save form UI config']);
});

// The code of a settings page with stand ins for the browser, and its requests go to the real routes. windows: every
// window that was opened, its answer comes at once
function openPage() {
    const js = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    const elements = {};
    const windows = [];
    const net = { down: false, errorPage: false, sent: [], reloads: 0 }; // sent: every request that changes something
    const page = vm.createContext({
        console: { error() {}, warn() {}, log() {} }, escapeHtmlSafe: (text) => String(text), kioskPreviewDraft() {}, setInterval() {}, setTimeout() {},
        uiAlert: async (options) => { windows.push(options); }, uiConfirm: async () => true,
        document: { getElementById: (id) => (html.includes(`id="${id}"`) ? (elements[id] ??= { value: '', innerHTML: '', textContent: '', hidden: true, checked: false, addEventListener() {} }) : null), addEventListener() {}, removeEventListener() {} },
        addEventListener() {},
        fetch: async (url, options = {}) => {
            if (net.down) throw new TypeError('Failed to fetch');
            if (options.method) net.sent.push(url);
            if (net.errorPage) return { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } };
            const { status, body } = await quiet(() => send(adminRoutes, options.method || 'GET', url.replace('/api/admin', ''), options.body ? JSON.parse(options.body) : {}));
            return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) };
        }
    });
    page.window = page;
    page.location = { reload() { net.reloads++; } };
    // the functions with these names, out of a file
    const parts = (file, ...names) => names.map((name) => new RegExp(`^(?:async )?(?:function ${name}\\([\\s\\S]*?\\n\\}|const ${name} = [\\s\\S]*?;)$`, 'm').exec(js(file).replace(/\r\n/g, '\n'))[0]).join('\n');
    vm.runInContext(`${parts('uiKit.js', 'uiPill', 'uiFileProblem', 'UI_FILE_HELD', 'uiFileIsBack')}\n${js('formUi.js')}\n${js('unsaved.js')}`, page);
    return { page, elements, windows, net, parts, run: (code) => vm.runInContext(code, page) };
}

// another program holds this settings file from now on; gives the function that lets it go
function hold(t, name) {
    const real = fs.readFileSync;
    const holding = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        if (path.basename(String(file)) === name) throw Object.assign(new Error('EBUSY: made up'), { code: 'EBUSY' });
        return real(file, ...rest);
    });
    return () => holding.mock.restore();
}

test('the settings pages say why they show the built in settings, and never save those over the real ones', async (t) => {
    const { page, elements, windows, net, parts } = openPage();
    vm.runInContext(`const said = {}; let parameterSaving = null; function fillParameterIcons() {} function bindParameterChanges() {} function bindParameterPreview() {} function loadParameterOverlayOptions() {}
        function populateParameterForm() {} function parameterValues() {} async function takeSavedParameters() { return []; } function setParameterStatus(text) { said.last = text; } function collectParameterForm() { return { feedbackMessages: {}, layoutSettings: {} }; } function changedParameters() { return { feedbackMessages: {}, seen: { 'feedbackMessages.thankYouTitle': 'Ours' } }; }
        ${parts('parameters.js', 'loadParameters', 'saveParameters')}
        const badgeTemplateState = {}; const DEFAULT_BADGE_EMAIL_BADGES = []; function prepareBadgeEmailPage() {} function populateBadgeTemplatePicker() {} function renderBadgeTemplateForm() {}
        function readCurrentBadgeTemplateForm() {} function setBadgeTemplateStatus(type, text) { said.last = text; }
        ${parts('email.js', 'badgeTemplateText', 'badgeTemplateChanged', 'takeBadgeTemplates', 'loadBadgeEmailTemplates', 'saveBadgeEmailTemplates')}`, page);
    const views = [[PARAMS, 'pa-problem', 'loadParameters()', 'saveParameters()', () => vm.runInContext('said.last', page), 'saved successfully'],
        [STORES[2], 'be-problem', 'loadBadgeEmailTemplates()', 'saveBadgeEmailTemplates()', () => vm.runInContext('said.last', page), 'Badge email templates saved'],
        [FORM_UI, 'fm-problem', 'loadFormUISettings()', 'saveFormUISettings()', () => elements['fm-status'].innerHTML, 'Changes saved'],
        [FORM_UI, 'landing-qr-problem', 'loadLandingPageQR()', 'saveLandingPageQR()', () => elements['landing-qr-status'].innerHTML, 'Saved: ']];
    for (const [store, note, load, save, status, saved] of views) {
        clear();
        await quiet(() => store.save('Ours'));
        await vm.runInContext(load, page);
        assert.deepEqual([elements[note].hidden, elements[note].textContent], [true, ''], `${note} is not shown for a good file`);
        fs.writeFileSync(at(store.name), '{"cut');
        await vm.runInContext(load, page);
        assert.equal(elements[note].hidden, false, note);
        assert.match(elements[note].textContent, /^The .* could not be read: it is cut off or damaged\. The .*built in .*\. The damaged file is still there, and a copy of it is kept when (these|Kiosk) [sS]ettings are saved again\.$/);
        const real = fs.renameSync;
        fs.renameSync = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' }); };
        try { await vm.runInContext(save, page); } finally { fs.renameSync = real; }
        assert.match(status(), /could not be saved, because another program has it open\. Try again in a minute\./, note);
        assert.equal(elements[note].hidden, false, `${note} stays while nothing was saved`);
        await vm.runInContext(save, page);
        assert.ok(status().includes(saved), status());
        assert.equal(elements[note].hidden, true, `${note} goes away with the save`);
        // the page was opened with the damaged file, and somebody puts the good one back before the save
        await quiet(() => store.save('Ours'));
        const ours = fs.readFileSync(at(store.name));
        fs.writeFileSync(at(store.name), '{"cut');
        await vm.runInContext(load, page);
        fs.writeFileSync(at(store.name), ours);
        windows.length = 0;
        await vm.runInContext(save, page);
        assert.equal(await store.read(), 'Ours', `${note}: the built in settings never replace the real ones`);
        assert.equal(elements[note].hidden, true);
        const readsFirst = note === 'landing-qr-problem'; // that page reads the other settings again before it saves its switch
        if (!readsFirst) {
            assert.match(status(), /Nothing was saved\. This page now shows the saved settings, so make your change again\./);
            assert.deepEqual(windows.map((w) => w.title), ['Nothing was saved'], 'a window, so a second click on Save lands nowhere');
            assert.deepEqual(fs.readFileSync(at(store.name)), ours);
            await vm.runInContext(save, page);
        }
        assert.ok(status().includes(saved), `the next save of ${note} goes through: ${status()}`);
        // held while the page is opened and while it is saved: it could be let go in the middle of the save, so nothing is sent
        await quiet(() => store.save('Ours'));
        const letGo = hold(t, store.name);
        await vm.runInContext(load, page);
        net.sent.length = 0;
        await vm.runInContext(save, page);
        assert.match(status(), /Nothing was saved, because the settings file cannot be opened just now\. Try again in a minute\./, note);
        assert.deepEqual([net.sent, elements[note].hidden], [[], false]);
        letGo();
        await vm.runInContext(save, page);
        assert.deepEqual([net.sent.length, elements[note].hidden, await store.read()], [readsFirst ? 1 : 0, true, 'Ours'], 'then the real settings are loaded first');
        // an error page, or no answer at all, says nothing about the file: nothing is sent
        fs.writeFileSync(at(store.name), '{"cut');
        await vm.runInContext(load, page);
        for (const fails of ['errorPage', 'down']) {
            net.sent.length = 0;
            net[fails] = true;
            await vm.runInContext(save, page);
            net[fails] = false;
            assert.deepEqual([net.sent, elements[note].hidden], [[], false], `${note} ${fails}`);
            if (!readsFirst) assert.match(status(), /Nothing was saved, because the server did not answer\. Try again in a minute\./);
        }
        if (store !== FORM_UI) continue;
        // the two pages of this file read it again before a save: held at that moment only, nothing is sent either
        await vm.runInContext(load, page);
        const letGoAgain = hold(t, store.name);
        net.sent.length = 0;
        await vm.runInContext(save, page);
        letGoAgain();
        assert.match(status(), /Nothing was saved, because the settings file cannot be opened just now\./, note);
        assert.deepEqual(net.sent, [], note);
    }
});

test('Tree Settings never saves or resets with the built in settings while the real ones can be read again', async (t) => {
    const { elements, windows, net, parts, run } = openPage();
    // one of the page's own saves: it sends its whole group as the form has it
    run(`const form = {}; const did = []; let bar = ''; let parameterSaving = null; const parameterForm = {}, parameterLoaded = {}, parameterSnapshot = new Map(), TREEADJ_TWINS = []; let treeAdjSaving = false; const treeAdjEl = (id) => id && document.getElementById(id);
        function fillParameterIcons() {} function bindParameterChanges() {} function bindParameterPreview() {} function loadParameterOverlayOptions() {} function setParameterStatus() {}
        let kept = ''; function populateParameterForm(p) { form.title = kept = p.feedbackMessages.thankYouTitle; } function parameterValues() {} async function takeSavedParameters(p) { populateParameterForm(p); return []; }
        const put = (title) => fetch('/api/admin/parameters/feedbackMessages', { method: 'PUT', body: JSON.stringify({ thankYouTitle: title }) });
        const group = { id: 'one', run: async () => { did.push('save'); await put(form.title); }, owns: () => false };
        const TREEADJ_GROUPS = [group]; const TREEADJ_RESET_GROUP = {}; let pending = [group];
        function treeAdjPending() { return { groups: pending, folds: ['one'] }; } function treeAdjSnapshot() { return [[{ id: 'tree3d-title' }, form.title]]; } function treeAdjRestore([[, title]]) { form.title = title; }
        function treeAdjShowBar(text) { bar = text; } let saved = ''; async function treeAdjReadSaved() { saved = form.title; } function treeAdjChangeMap() { return { one: [] }; } function treeAdjNamed() { return []; } function treeAdjFoldName(x) { return x; }
        async function resetOne() { did.push('reset'); await put('Reset'); }
        let toast = ''; function showNotification(text) { toast = text; } function treeAdjMode() { return '3d'; } function treeAdjRenderWall() {} function collectParameterForm() { did.push('canopy'); return { feedbackMessages: { thankYouTitle: form.title }, layoutSettings: {} }; }
        function changedParameters() { return form.title === kept ? { seen: {} } : { ...collectParameterForm(), seen: { 'feedbackMessages.thankYouTitle': kept } }; }
        ${parts('parameters.js', 'loadParameters', 'saveParameters')}
        const canopy = { id: 'canopy', run: () => saveParameters(), owns: () => false };
        window.loadParameters = loadParameters; window.resetOne = resetOne;
        let refreshed = 0; async function loadDigitalTreeData() { refreshed++; } function loadAvailableLeafImages() {} function loadAvailableVipLeafImages() {}
        ${parts('tree.js', 'refreshTreeData')}
        ${parts('treeAdjustment.js', 'treeAdjSaveAll', 'treeAdjFileIsBack', 'treeAdjFileCameBack', 'treeAdjFileNote', 'treeAdjDiscard', 'treeAdjResetClick', 'treeAdjShowOnWall')}`);
    const reset = () => run("treeAdjResetClick({ target: { closest: () => ({ getAttribute: () => 'resetOne()' }) }, preventDefault() {}, stopPropagation() {} })");
    const did = () => run('did.splice(0).join()');
    const note = () => !elements['treeadj-problem'].hidden;
    const openWithBrokenFile = async (known = false) => {
        await quiet(() => PARAMS.save('Ours'));
        const ours = fs.readFileSync(at(PARAMS.name));
        fs.writeFileSync(at(PARAMS.name), '{"cut');
        if (!known) neverRead();
        await run('loadParameters()');
        assert.deepEqual([note(), run('form.title')], [true, known ? 'Ours' : PARAMS.builtIn]);
        return () => fs.writeFileSync(at(PARAMS.name), ours);
    };
    clear();
    for (const save of [() => run('treeAdjSaveAll()'), () => { run('pending = []'); return reset(); }]) {
        const putBack = await openWithBrokenFile();
        putBack();
        windows.length = net.reloads = 0;
        await save();
        assert.deepEqual([did(), windows.length, note(), run('form.title')], ['', 1, false, 'Ours'], 'nothing is sent, and the form shows the real settings');
        assert.equal(net.reloads, 1, 'the whole admin page is loaded again: the wall layout is read only then');
        assert.equal(run('bar'), 'Nothing was saved. This page now shows the saved settings, so make your change again.');
        assert.equal(PARAMS.read(), 'Ours');
        await save();
        assert.match(did(), /^(save|reset)$/, 'the next one goes through');
        assert.equal(net.reloads, 1);
    }
    // Refresh and Discard save nothing, but the page they leave behind must not hold the built in settings either
    for (const press of ['refreshTreeData()', 'treeAdjDiscard()']) {
        const putBack = await openWithBrokenFile();
        net.reloads = 0;
        run('refreshed = 0');
        await run(press);
        assert.deepEqual([net.reloads, note()], [0, true], `${press}: still damaged, so the page stays`);
        putBack();
        await run(press);
        assert.deepEqual([net.reloads, note()], [1, false], press);
        await run(press);
        assert.deepEqual([net.reloads, note()], [1, false], `${press}: once`);
        assert.equal(run('refreshed'), press === 'refreshTreeData()' ? 2 : 0);
    }
    run('pending = [group]');
    // the file can be read again but for one value: the page still holds the built in settings, so nothing is sent either
    for (const press of ['treeAdjSaveAll()', 'refreshTreeData()', 'treeAdjDiscard()']) {
        (await openWithBrokenFile())();
        fs.writeFileSync(at(PARAMS.name), JSON.stringify({ ...JSON.parse(fs.readFileSync(at(PARAMS.name), 'utf8')), featureFlags: { photoUploadEnabled: 'false' } }));
        net.reloads = 0;
        await quiet(() => run(press));
        assert.deepEqual([did(), net.reloads, note(), run('form.title')], ['', 1, true, 'Ours'], press);
        await quiet(() => run(press));
        assert.deepEqual([did(), net.reloads], [press === 'treeAdjSaveAll()' ? 'save' : '', 1], `${press}: the note it shows now is known`);
    }
    // over a file that is still damaged a section would save the built in settings of all the others too: only Kiosk Settings may
    await openWithBrokenFile();
    for (const press of [() => run('treeAdjSaveAll()'), reset]) {
        await press();
        assert.match(did(), /^(save|reset)$/);
        assert.deepEqual([note(), fs.readFileSync(at(PARAMS.name), 'utf8')], [true, '{"cut']);
    }
    assert.match(elements['treeadj-problem'].textContent, /kept when Kiosk Settings are saved again\.$/);
    // a server that knows what was saved: the save goes through, and the note is gone for the save after it
    await openWithBrokenFile(true);
    await run('treeAdjSaveAll()');
    assert.deepEqual([did(), note(), run('bar')], ['save', false, 'All changes saved.']);
    await run('treeAdjSaveAll()');
    assert.deepEqual([did(), run('bar'), run('treeAdjSaving')], ['save', 'All changes saved.', false]);
    await openWithBrokenFile(true);
    await reset();
    assert.deepEqual([did(), note()], ['reset', false]);
    // two sections over a damaged file: the first save makes the new file, and the second one still goes through
    await openWithBrokenFile(true);
    run("pending = [group, canopy]; form.title = 'Typed'");
    windows.length = 0;
    await run('treeAdjSaveAll()');
    assert.deepEqual([did(), windows.length, run('bar'), PARAMS.read()], ['save,canopy', 0, 'All changes saved.', 'Typed']);
    run('pending = [group]');
    // a file that is still held can be let go in the middle of a save, so nothing is sent and the note stays
    const wall = () => run('treeAdjShowOnWall()');
    const mode = () => JSON.parse(fs.readFileSync(at(PARAMS.name), 'utf8')).treeParameters?.treeDisplayMode;
    await quiet(() => PARAMS.save('Ours'));
    const letGo = hold(t, PARAMS.name);
    await run('loadParameters()');
    net.sent.length = 0;
    for (const [act, said] of [[() => run('treeAdjSaveAll()'), 'bar'], [reset, 'bar'], [wall, 'toast']]) {
        run("bar = ''; toast = ''");
        await act();
        assert.deepEqual([did(), net.sent, note(), run(said)], ['', [], true, 'Nothing was saved, because the settings file cannot be opened just now. Try again in a minute.']);
        assert.equal(net.reloads, 1, 'the page stays');
    }
    letGo();
    // the switch of the wall loads the real settings too, or the save after it would lose them
    await wall();
    assert.deepEqual([net.sent, note(), run('form.title'), run('toast')], [[], false, 'Ours', 'Nothing was saved. This page now shows the saved settings, so make your change again.']);
    await wall();
    assert.deepEqual([mode(), PARAMS.read(), run('toast')], ['3d', 'Ours', 'The wall now shows the 3D tree.']);
    // without an answer about the file nothing is sent
    await openWithBrokenFile();
    net.down = true;
    for (const press of [() => run('treeAdjSaveAll()'), reset]) {
        run("bar = ''");
        await press();
        assert.deepEqual([did(), run('bar'), run('treeAdjSaving'), note()], ['', 'Nothing was saved, because the server did not answer. Try again in a minute.', false, true]);
    }
});

test('while the database is down the entries of settings in files wait on this PC, and no entry claims work that needs the database', async (t) => {
    clear();
    const pendingAudit = require('../../backend/core/pendingAudit');
    const down = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    pendingAudit.start({ dir: at('pending-audit'), pool: () => ({ getConnection: (done) => setImmediate(done, down()) }), log: { log() {}, warn() {} } });
    outcome.error = down();
    t.after(() => { pendingAudit.stop(); outcome.error = null; });
    asked.length = 0;
    const waiting = () => fs.readdirSync(at('pending-audit')).map((file) => JSON.parse(fs.readFileSync(path.join(at('pending-audit'), file), 'utf8'))).map((e) => `${e.action} ${e.username}`).sort();
    const sent = () => asked.filter(({ sql }) => /INTO audit_logs/.test(sql)).length;
    const saves = [['PUT', '/form-ui', { ...FORM, landingTitle: 'Ours' }], ['PUT', '/parameters/feedbackMessages', { thankYouTitle: 'Ours' }],
        ['PUT', '/badge-email-templates', { templates: templates.getBadgeEmailTemplates() }], ['PUT', '/email-config', { provider: 'gmail', gmail: { user: 'u', pass: 'made-up' } }], ['POST', '/logout-audit', {}]];
    for (const [method, url, body] of saves) assert.equal((await quiet(() => send(adminRoutes, method, url, body))).status, 200, url);
    assert.deepEqual(waiting(), ['BADGE_EMAIL_TEMPLATES_UPDATED tester', 'EMAIL_CONFIG_UPDATED tester', 'FORM_UI_UPDATED tester', 'LOGOUT tester', 'PARAMETERS_UPDATED tester']);
    assert.equal(sent(), 0, 'none of them is sent only once');
    // the work of these needs the database, and core/auditActions.js writes their entry only after it
    for (const [method, url] of [['DELETE', '/users/7'], ['DELETE', '/questions/7'], ['DELETE', '/overlays/7']]) assert.ok((await quiet(() => send(adminRoutes, method, url))).status >= 500, url);
    assert.deepEqual([waiting().length, sent()], [saves.length, 0], 'nothing was deleted, so no entry may say so later');
});
// <Jun Kai end>
