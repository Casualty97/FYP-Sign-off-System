// Owner: Role 3, Jun Kai.
// Unit tests for the settings files the admin page saves (backend/core/settingsFile.js): the kiosk settings, the mail
// account, the badge email texts, the start screen texts and the pledge topics. A file that is cut off or damaged is
// read as the built in settings, is copied before anything is saved over it, and is never quoted in a log line or an
// answer. Every store and route runs for real on a temp folder, with a stand-in database, so backend/data is never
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
    if (done) done.call({ lastID: 41, changes: outcome.changes }, outcome.error, []);
};
stub('../../backend/core/db', { all: ask, get: ask, run: ask, query: ask, pool: { query: ask, promise: () => ({ query: async () => [[]] }), on() {} }, onNewPool() {} });
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });
// the real paths, with the settings files and the uploads in the temp folder
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });

const parameters = require('../../backend/features/parameters/store');
const email = require('../../backend/features/email/configStore');
const templates = require('../../backend/features/email/templateStore');
const adminRoutes = require('../../backend/features/admin/routes');
const pledgeRoutes = require('../../backend/features/pledgeboard/routes');
const emailRoutes = require('../../backend/features/email/adminRoutes');

// one request to a router by a signed-in System Admin: { status, body }
function send(router, method, url, body = {}) {
    return new Promise((resolve, reject) => {
        const req = {
            method, url, originalUrl: url, body, query: {}, headers: { 'user-agent': 'unit test' }, ip: '127.0.0.1', connection: {},
            session: { user: { id: 1, username: 'tester', role: 'system_admin' } }, get() { return undefined; }
        };
        const res = {
            statusCode: 200, headersSent: false,
            set() { return res; }, setHeader() {}, getHeader() {},
            status(code) { res.statusCode = code; return res; },
            json(value) { resolve({ status: res.statusCode, body: value }); return res; }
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
// builtIn is what read() gives when the file has no text of its own.
const STORES = [
    {
        name: 'parametersConfig.json', builtIn: parameters.readParametersConfig().feedbackMessages.thankYouTitle,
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
const clear = () => { for (const f of fs.readdirSync(DIR)) fs.rmSync(at(f), { recursive: true, force: true }); };

for (const store of STORES) {
    test(`${store.name}: half a file is read as the built in settings, and is kept as a copy when a save replaces it`, async () => {
        clear();
        await quiet(() => store.save('Our own text'));
        assert.equal(await store.read(), 'Our own text');
        const whole = fs.readFileSync(at(store.name));
        const half = whole.subarray(0, Math.floor(whole.length / 2));
        fs.writeFileSync(at(store.name), half);
        assert.equal(await quiet(store.read), store.builtIn);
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
    // next to reads without a break Windows can refuse a swap for a whole second; that save says it failed and the one before it stays
    assert.equal(parameters.readParametersConfig().feedbackMessages.thankYouTitle, `v${last}`);
    assert.ok(failed <= 20, `${failed} of 200 saves failed because the file was being read`);
});

const PARAMS = STORES[0];
const MAIL = STORES[1];
const settingsFile = require('../../backend/core/settingsFile');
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
        assert.equal(await quiet(store.read), store.builtIn, 'the kiosk keeps running on the built in settings');
        const saved = await quiet(async () => { try { return await store.save('Other'); } catch { return false; } });
        const [problem] = settingsFile.problems();
        held.mock.restore();
        assert.equal(saved, false);
        assert.equal(problem.name, store.name);
        assert.match(problem.text, /could not be opened just now\..* until it opens again\. Nothing is saved over it before that\.$/);
        assert.doesNotMatch(problem.text, /damaged/);
        assert.equal(await store.read(), 'Ours');
        assert.deepEqual(copiesOf(store.name), []);
        assert.deepEqual(settingsFile.problems(), []);
        assert.equal(await quiet(() => store.save('Other')), true, 'a save works again once the file opens');
    });
}

test('a save made from the built in settings is refused when the file opens again in the middle of it', async (t) => {
    clear();
    await quiet(() => parameters.updateCategory('feedbackMessages', { thankYouTitle: 'Ours', consentPrompt: 'Our prompt' }));
    parameters.readParametersConfig();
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
    // the pledge topics have a reader of their own in the pledgeboard
    for (const store of STORES.filter((s) => s.name !== 'pledge-topics.json')) {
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
    let tries = 0;
    t.mock.method(fs, 'readFileSync', (file, options) => {
        if (String(file) === at(PARAMS.name) && ++tries <= 3) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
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
            // the pledge topics are read by a function of the pledgeboard that still passes the JSON error on
            const own = store.name === 'pledge-topics.json' ? lines.filter((l) => !l.startsWith('Error reading pledge topic config:')) : lines;
            assert.ok(own.length > 0, `${store.name}: the damage was logged`);
            for (const line of [...own, JSON.stringify(answers)]) assert.ok(!line.includes('MADEUP'), `${store.name}, ${text.length} characters: ${line.replaceAll(SECRET, '(the secret)').slice(0, 200)}`);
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
    assert.deepEqual(first.lines, ['⚠️ parametersConfig.json could not be read: it is cut off or damaged. The built in kiosk settings are in use.']);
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
        { name: 'parametersConfig.json', text: 'The kiosk settings file (parametersConfig.json) could not be read. The built in kiosk settings are in use. The damaged file is still there, and a copy of it is kept when these settings are saved again.' },
        { name: 'emailConfig.json', text: 'The mail account file (emailConfig.json) could not be read. After a restart the kiosk has no mail login until the account is entered again on the Mail Account page. The damaged file is still there, and a copy of it is kept when these settings are saved again.' }
    ]);
    await quiet(() => PARAMS.save('New'));
    await quiet(() => MAIL.save('a@example.com'));
    const after = settingsFile.problems();
    assert.equal(after.length, 2, 'a save does not make the damage disappear unseen');
    assert.match(after[0].text, /^The kiosk settings file \(parametersConfig\.json\) was damaged\. A copy of it was kept on 23 Dec 2026,? (at )?4:20.am, before new settings were saved: parametersConfig\.damaged-20261223-042015\.json in backend\/data\. Check the kiosk and tree settings: some may be back to the built in ones\. This line goes away 7 days after the copy was made\.$/);
    assert.match(after[1].text, /Check the mail account and send a test email\./);
    const day = 24 * 60 * 60 * 1000;
    assert.equal(settingsFile.problems(new Date(Date.now() + 7 * day)).length, 2);
    assert.equal(settingsFile.problems(new Date(Date.now() + 7 * day + 1000)).length, 0);
    assert.equal(settingsFile.problems(new Date(Date.now() - 30 * day)).length, 2, 'a clock that was put back hides nothing');
    fs.writeFileSync(at(PARAMS.name), '{"cut again');
    const again = settingsFile.problems().filter((p) => p.name === PARAMS.name);
    assert.equal(again.length, 1);
    assert.match(again[0].text, /could not be read\. .* The damaged file is still there/);
});

test('the words for staff are plain: no dashes, no AI and no promise about what was lost', () => {
    clear();
    for (const store of STORES) fs.writeFileSync(at(store.name), '');
    const texts = settingsFile.problems().map((p) => p.text);
    assert.equal(texts.length, 5);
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
        await assert.rejects(service.reloadEmailService(), /^Error: The mail account file \(emailConfig\.json\) could not be read\./);
        const { status } = (await send(emailRoutes, 'GET', '/status')).body;
        assert.match(status.problem, /^The mail account file \(emailConfig\.json\) could not be read\./);
        assert.equal(email.getEmailConfig().provider, '', 'which provider it was is not known');
        // the page sends its masked password back: without the old one there is nothing to keep, so it asks for it
        const masked = await send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', senderEmail: 'new@example.com', gmail: { user: 'u', pass: '********' } });
        assert.deepEqual([masked.status, masked.body.error], [400, 'Missing gmail settings: pass']);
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

test('a mail account that was saved and could not be put back is a change too', async (t) => {
    clear();
    const service = require('../../backend/features/email/service');
    await quiet(() => MAIL.save('kiosk@example.com'));
    const body = { provider: 'gmail', senderEmail: 'other@example.com', gmail: { user: 'u', pass: 'made-up' } };
    const audits = () => asked.filter((q) => /INSERT INTO audit_logs/.test(q.sql)).length;
    t.mock.method(service, 'reloadEmailService', async () => { throw new Error('refused'); });
    asked.length = 0;
    const putBack = await quiet(() => send(adminRoutes, 'PUT', '/email-config', body));
    assert.match(putBack.body.error, /^Not saved/);
    assert.equal(MAIL.read(), 'kiosk@example.com');
    assert.equal(audits(), 0);
    // the same with a damaged file: there is no old account to put back, so an empty one stays, and the copy is there
    fs.writeFileSync(at(MAIL.name), '{"cut');
    await quiet(() => send(adminRoutes, 'PUT', '/email-config', body));
    assert.deepEqual([email.getEmailConfig().provider, MAIL.read(), audits()], ['gmail', '', 0]);
    assert.equal(copiesOf(MAIL.name).length, 1);
    await quiet(() => MAIL.save('kiosk@example.com'));
    const real = email.saveEmailConfig;
    let saves = 0;
    t.mock.method(email, 'saveEmailConfig', (cfg) => { if (++saves === 2) throw new Error('disk full'); real(cfg); });
    const stays = await quiet(() => send(adminRoutes, 'PUT', '/email-config', body));
    assert.equal(stays.status, 500);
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
        vm.runInContext(`${/function renderHealthSummary[\s\S]*?\n\}/.exec(source)[0]}\nrenderHealthSummary();`, page);
        return page.said.slice(0, 3);
    };
    const both = (a, b) => [{ key: 'server', status: a }, { key: 'disk', status: b }];
    const file = { name: 'a.json', text: 'The file could not be read.' };
    assert.deepEqual(shown({ checks: both('ok', 'ok') }), ['ok', 'All checks healthy', 'All 2 checks on this page are healthy.']);
    assert.deepEqual(shown({ checks: both('ok', 'ok'), settingsFiles: [] }), ['ok', 'All checks healthy', 'All 2 checks on this page are healthy.']);
    assert.deepEqual(shown({ checks: both('ok', 'ok'), settingsFiles: [file] }), ['warn', '1 settings file needs a look', 'The file could not be read. All 2 checks on this page are healthy.']);
    assert.deepEqual(shown({ checks: both('ok', 'ok'), settingsFiles: [file, file] }).slice(0, 2), ['warn', '2 settings files need a look']);
    assert.deepEqual(shown({ checks: both('warn', 'ok'), settingsFiles: [file] }).slice(0, 2), ['warn', '1 check needs attention']);
    const down = shown({ checks: both('down', 'ok'), settingsFiles: [file] });
    assert.deepEqual(down.slice(0, 2), ['down', '1 check is down']);
    assert.match(down[2], /^The file could not be read\. 1 healthy, 1 down\./);
});

test('a save keeps trying while the other server reads the file, and gives up without leaving a temp file', (t) => {
    clear();
    const file = at('any.json');
    fs.writeFileSync(file, '{"v":0}');
    const real = fs.renameSync;
    let refusals = 30;
    const rename = t.mock.method(fs, 'renameSync', (from, to) => {
        if (refusals-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        real(from, to);
    });
    writeJsonAtomic(file, { v: 1 });
    assert.equal(rename.mock.callCount(), 31);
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
    t.mock.method(fs, 'renameSync', (from, to) => { steps.push(['rename', path.basename(to)]); realRename(from, to); });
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

test('a save the disk refuses is told in a plain sentence, without the folder or the error text of the system', async (t) => {
    clear();
    await quiet(() => MAIL.save('ours@example.com'));
    t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error(`ENOSPC: no space left on device, rename '${at(MAIL.name)}'`), { code: 'ENOSPC' }); });
    const { status, body } = await quiet(() => send(adminRoutes, 'PUT', '/email-config', { provider: 'gmail', gmail: { user: 'u', pass: 'made-up' } }));
    assert.deepEqual([status, body.error], [500, 'emailConfig.json could not be written (ENOSPC), so nothing was saved and the old settings are still there.']);
    assert.equal(MAIL.read(), 'ours@example.com');
});

test('a save an admin waits for goes on trying after a background write would have given up', async (t) => {
    clear();
    await quiet(() => PARAMS.save('Ours'));
    const real = fs.renameSync;
    let from = null;
    t.mock.method(fs, 'renameSync', (tmp, file) => {
        from ??= performance.now();
        if (performance.now() - from < 500) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        real(tmp, file);
    });
    assert.throws(() => writeJsonAtomic(at('background.json'), {}), { code: 'EPERM' });
    from = null;
    assert.equal(await quiet(() => PARAMS.save('New')), true);
    assert.equal(PARAMS.read(), 'New');
});

test('a refused save does not block the save after it', async (t) => {
    clear();
    await quiet(() => MAIL.save('ours@example.com'));
    const good = fs.readFileSync(at(MAIL.name));
    fs.writeFileSync(at(MAIL.name), '{"cut');
    await quiet(MAIL.read);
    fs.writeFileSync(at(MAIL.name), good); // put back by hand, after the page was opened
    await quiet(async () => {
        assert.throws(() => email.saveEmailConfig({ provider: 'gmail' }), /emailConfig\.json can be read again only now, so nothing was saved over it\./);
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
    assert.deepEqual(lines, ['⚠️ parametersConfig.json could not be opened (EBUSY). The built in kiosk settings are in use until it opens again.']);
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
    const shown = async (status) => {
        const page = vm.createContext({ document: { getElementById: () => null }, emailAgo: () => 'today', setEmailHealth: (...args) => { page.said = args; },
            fetch: async () => ({ ok: true, json: async () => ({ success: true, status }) }), console });
        await vm.runInContext(`${/async function loadEmailHealth[\s\S]*?\n\}/.exec(source)[0]}\nloadEmailHealth();`, page);
        return page.said.slice(0, 3);
    };
    assert.deepEqual(await shown({ configured: false, problem: 'The file could not be read.' }), ['warn', 'The saved mail account cannot be read', 'The file could not be read.']);
    assert.equal((await shown({ configured: false, problem: null }))[1], 'No mail account set up');
});

test('the data export skips every copy of a damaged file and every temp file, by the names they really get', async () => {
    clear();
    fs.writeFileSync(at(MAIL.name), '{"cut');
    await quiet(() => MAIL.save('a@example.com'));
    const script = fs.readFileSync(path.join(__dirname, '../../scripts/install/package/Export-KioskData.ps1'), 'utf8');
    const list = /if \(\$pair\[0\] -eq 'backend\\data'\) \{ \$skip = @\('\/XF', ([^)]*)\) \}/.exec(script);
    assert.ok(list, 'the export has a list of names it leaves out of backend\\data');
    const patterns = [...list[1].matchAll(/'([^']+)'/g)].map((m) => new RegExp(`^${m[1].replace(/\./g, '\\.').replace(/\*/g, '.*')}$`));
    const skipped = (name) => patterns.some((re) => re.test(name));
    const [copy] = copiesOf(MAIL.name);
    assert.ok(skipped(copy), copy);
    assert.ok(skipped(copy.replace('.json', '-2.json')));
    assert.ok(skipped(`${MAIL.name}.${process.pid}.tmp`));
    for (const store of STORES) assert.ok(!skipped(store.name), store.name);
});
// <Jun Kai end>
