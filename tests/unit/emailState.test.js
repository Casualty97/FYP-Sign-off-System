// Owner: Role 3, Jun Kai.
// Unit tests for the state of the mail account (backend/features/email/state.js): which code each kind of settings file
// gives, that a change counts at once, and that no value of the file comes out. The file lies in a temp folder, all logins
// are made up and the mail library is a stand in. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeAtomic } = require('../../backend/core/jsonFile');

const BACKEND = path.join(__dirname, '..', '..', 'backend');
const SHIPPED = fs.readFileSync(path.join(BACKEND, 'config/defaults/emailConfig.json'), 'utf8');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-state-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const FILE = path.join(DIR, 'emailConfig.json');
require('nodemailer').createTransport = () => ({ sendMail: async () => ({}) });
const said = [];
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = (...parts) => said.push(parts.join(' '));

// a server that starts now: it never read the file before
function newServer() {
    for (const file of Object.keys(require.cache)) if (file.startsWith(BACKEND + path.sep)) delete require.cache[file];
    Object.assign(require('../../backend/core/paths'), { dataFile: (name) => path.join(DIR, name), DATA: DIR });
    const db = require.resolve('../../backend/core/db');
    require.cache[db] = { id: db, filename: db, loaded: true, exports: {} };
    return { ...require('../../backend/features/email/state'), hasLogin: require('../../backend/features/email/service').initEmailService };
}
const put = (content) => {
    fs.rmSync(FILE, { recursive: true, force: true });
    if (content !== null) writeAtomic(FILE, typeof content === 'string' ? content : JSON.stringify(content));
};
const login = { user: 'made-up-user', pass: 'made-up-pass' };
const server = { host: 'mail.example.test', port: 587, ...login };

test('each kind of file gives its own code, and a login is there for the code "set" alone', () => {
    const rows = {
        'not-set-up': [null, SHIPPED, '{}', { provider: 'outlook' }, { provider: '' }, { provider: 'custom', senderEmail: 'a@example.test', custom: { host: '', port: 25, secure: true, user: '', pass: '' } }, { gmail: null, custom: null }],
        unreadable: ['', JSON.stringify({ provider: 'custom', custom: server }).slice(0, 60), '[]', 'null', { provider: 'pigeon' }, { provider: 'constructor', gmail: login }, { provider: 7 },
            '{"provider":{"toString":null}}', `{"provider":${'['.repeat(20000)}${']'.repeat(20000)}}`], // these two cannot even be made a text
        incomplete: [
            { provider: 'gmail', gmail: { user: login.user } }, { gmail: { pass: login.pass } }, { provider: 'outlook', outlook: { pass: login.pass } }, { provider: 'outlook', outlook: { user: login.user } }, { provider: 'custom', custom: { host: server.host } },
            { provider: 'custom', custom: { ...server, port: '' } }, { provider: 'custom', custom: login },
            { provider: 'custom', gmail: login }, { provider: 'gmail', custom: server }, { outlook: login } // under another provider than the chosen one
        ],
        set: [{ provider: 'gmail', gmail: login }, { gmail: login }, { provider: 'Outlook', outlook: login }, { provider: 'CUSTOM', custom: server }, { provider: 'custom', custom: { ...login, host: server.host } }]
    };
    for (const [code, files] of Object.entries(rows)) for (const content of files) {
        put(content);
        const { ofFile, hasLogin } = newServer(), name = `${code}: ${JSON.stringify(content)}`;
        assert.equal(ofFile(), code, name);
        assert.equal(hasLogin(), code === 'set', name);
        assert.equal(ofFile(), code, `${name}, asked again`);
    }
    fs.rmSync(FILE);
    fs.mkdirSync(FILE); // cannot be opened as a file
    assert.equal(newServer().ofFile(), 'unreadable');
    assert.equal(said.some((line) => /made-up/.test(line)), false, 'no line holds a part of a login');
});

test('a change counts at once, and a file that went away is gone only for a server that read an account in it', () => {
    put('{}');
    const { ofFile } = newServer();
    for (const [content, code] of [['{}', 'not-set-up'], [null, 'not-set-up'], [{ gmail: login }, 'set'], [null, 'gone'], ['{"provider":', 'unreadable'], [null, 'gone'], [{ gmail: { user: 'x' } }, 'incomplete'], ['{}', 'not-set-up'], [{ custom: server, provider: 'custom' }, 'set']]) {
        put(content);
        assert.equal(ofFile(), code, JSON.stringify(content));
    }
    put(null);
    assert.equal(newServer().ofFile(), 'not-set-up');
});

test('the file is read once for each change, and one that another program holds is tried again', (t) => {
    put({ gmail: login });
    const { ofFile } = newServer();
    ofFile();
    const real = fs.readFileSync;
    let held = false, reads = 0, during = null;
    t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        if (file !== FILE) return real(file, ...rest);
        reads++;
        if (held) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        const text = real(file, ...rest), save = during;
        during = null;
        if (save) save();
        return text;
    });
    for (let i = 0; i < 5; i++) assert.equal(ofFile(), 'set');
    assert.equal(reads, 0);
    put({ outlook: login, provider: 'outlook' });
    for (let i = 0; i < 5; i++) assert.equal(ofFile(), 'set');
    assert.equal(reads, 1);
    // a save that lands during the read counts the next time
    put('{}');
    during = () => put({ gmail: login });
    assert.deepEqual([ofFile(), ofFile()], ['not-set-up', 'set']);
    held = true;
    put({ provider: 'gmail' });
    assert.equal(ofFile(), 'unreadable');
    held = false;
    assert.equal(ofFile(), 'not-set-up', 'the same file, and now it opens');
});

test('the page of the visitors gets both switches off while no account is set up, and the saved ones after that', () => {
    const saved = Object.freeze({ thankYouEmailEnabled: true, badgeEmailEnabled: false, other: true });
    put('{}');
    const { flagsForVisitors } = newServer();
    assert.deepEqual(flagsForVisitors(saved), { thankYouEmailEnabled: false, badgeEmailEnabled: false, other: true });
    assert.deepEqual(flagsForVisitors(undefined), { thankYouEmailEnabled: false, badgeEmailEnabled: false });
    for (const content of [{ gmail: login }, { gmail: { user: 'x' } }, '{"cut', null]) {
        put(content);
        assert.deepEqual(flagsForVisitors(saved), saved, JSON.stringify(content));
    }
});
// <Jun Kai end>
