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
const ask = function (sql, params, done) {
    if (typeof params === 'function') { done = params; params = []; }
    asked.push({ sql: String(sql), params });
    if (done) done.call({ lastID: 41, changes: 1 }, null, []);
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
        const dir = process.argv[1];
        Object.assign(require('./backend/core/paths'), { dataFile: (name) => path.join(dir, name), DATA: dir });
        const store = require('./backend/features/parameters/store');
        console.log = () => {};
        const failed = [];
        for (let i = 1; i <= 200; i++) {
            const ok = store.updateCategory('feedbackMessages', { thankYouTitle: 'v' + i, consentPrompt: 'x'.repeat(200000), pledgePrompt: 'v' + i });
            if (!ok) failed.push(i);
        }
        process.stdout.write(JSON.stringify({ failed: failed.length }));
    `;
    await quiet(() => parameters.updateCategory('feedbackMessages', { thankYouTitle: 'v0', pledgePrompt: 'v0' }));
    const saver = spawn(process.execPath, ['-e', SAVER, DIR], { cwd: path.join(__dirname, '..', '..'), stdio: ['ignore', 'pipe', 'inherit'] });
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
    const { failed } = JSON.parse(out);
    console.log(`${reads} reads next to 200 saves: ${seen.size} saved versions seen, ${wrong} wrong reads, ${failed} failed saves`);
    assert.ok(seen.size > 20, `the reads ran next to the saves (${seen.size} versions seen in ${reads} reads)`);
    assert.equal(wrong, 0, `${wrong} of ${reads} reads gave the built in settings or a mix of two saves`);
    assert.equal(failed, 0, `${failed} of 200 saves failed because the file was being read`);
});
// <Jun Kai end>
