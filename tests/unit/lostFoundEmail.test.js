// Owner: Role 3, Jun Kai.
// Unit tests for the email that staff get about a Lost & Found report, and for the line about the mail account at the start
// of a server (startEmail in backend/features/email/service.js). A report goes through the real route, and the emails are
// only collected (helpers/kioskRoutes.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { create, request, settle } = require('./helpers/kioskRoutes');

let said = [];
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = (...parts) => said.push(parts.join(' '));

const kiosk = create();
test.after(() => kiosk.remove());
fs.mkdirSync(path.join(kiosk.uploads, 'lost-found'), { recursive: true });
const service = require('../../backend/features/email/service');
const REPORT = { type: 'found', item: 'Blue umbrella', location: 'Lobby', contact: 'private.person@example.test 81234567', details: 'With a wooden handle' };
const PHOTO = 'data:image/png;base64,iVBORw0KGgo=';
const WORDS = 'on the Lost & Found page of the admin page.';

// one report of a visitor: the email it made
async function emailFor(report) {
    kiosk.mails.length = 0;
    const { status, body } = await request(kiosk, 'POST', '/api/feedback/lost-found', { body: { report } });
    assert.deepEqual([status, body.success], [200, true], body.error);
    await settle();
    assert.equal(kiosk.mails.length, 1);
    return { ...kiosk.mails[0], code: body.trackingCode, photo: body.itemPhotoPath };
}

test('the email leads to the admin page with its full address, and says when there is a photo', async () => {
    let asked = 0;
    service.startEmail({ linkBase: () => { asked++; return 'https://10.1.2.3:3350'; } });
    assert.equal(asked, 0, 'the address is looked up for each email, because it can change');
    for (const [photo, where] of [[PHOTO, `The contact of the visitor and a photo of the item are ${WORDS}`], [undefined, `The contact of the visitor is ${WORDS}`]]) {
        const mail = await emailFor({ ...REPORT, itemPhotoDataUrl: photo, itemPhotoName: 'umbrella.png' });
        assert.ok(mail.text.endsWith(`\n\n${where}\nhttps://10.1.2.3:3350/admin#lost-found`), mail.text);
        assert.ok(mail.html.includes(where.replace('&', '&amp;')));
        assert.deepEqual([...mail.html.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1]), ['https://10.1.2.3:3350/admin#lost-found'], 'the only address in the email');
        for (const part of [mail.code, 'FOUND', 'Blue umbrella', 'Lobby', 'With a wooden handle']) assert.ok(mail.text.includes(part) && mail.html.includes(part), part);
        assert.equal(Boolean(mail.photo), Boolean(photo));
    }
});

test('the address is only text in the email', async () => {
    service.startEmail({ linkBase: () => 'https://10.1.2.3:3350/"><b>' });
    assert.ok((await emailFor(REPORT)).html.includes('href="https://10.1.2.3:3350/&quot;&gt;&lt;b&gt;/admin#lost-found"'));
});

test('neither the contact of the visitor nor the photo is in the email', async () => {
    service.startEmail({ linkBase: () => 'https://10.1.2.3:3350' });
    const mail = await emailFor({ ...REPORT, itemPhotoDataUrl: PHOTO, itemPhotoName: 'umbrella.png' });
    assert.equal(mail.attachments, undefined);
    for (const secret of ['private.person', '81234567', mail.photo, path.basename(mail.photo), 'base64']) assert.ok(!JSON.stringify(mail.text + mail.html + mail.subject).includes(secret), secret);
});

test('without an address the email has the words and no link', async () => {
    for (const linkBase of [() => '', () => { throw new Error('no network'); }]) {
        service.startEmail({ linkBase });
        said = [];
        const mail = await emailFor(REPORT);
        assert.equal(said.some((line) => /goes out without its link: no network/.test(line)), linkBase.toString().includes('no network'), 'an error is in the log');
        assert.ok(mail.text.endsWith(`The contact of the visitor is ${WORDS}`), mail.text);
        assert.doesNotMatch(mail.html, /<a |href/);
    }
});

test('a report without a mail account is saved, and leaves no line in the log', async () => {
    const file = require('../../backend/core/paths').dataFile('emailConfig.json');
    const saved = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, '{"provider":"gmail"}');
    kiosk.mails.length = 0;
    const capture = require('../../backend/core/log').captureEvents('unit', { dir: kiosk.folder });
    const { body } = await request(kiosk, 'POST', '/api/feedback/lost-found', { body: { report: REPORT } });
    await settle();
    assert.equal((await service.sendLostFoundAlertEmail({ id: 1 })).error, 'The kiosk has no mail account, so no email was sent. It is entered on the Mail Account page.');
    capture.stop();
    assert.deepEqual([body.success, kiosk.mails.length, fs.readFileSync(capture.file, 'utf8')], [true, 0, '']);
    fs.writeFileSync(file, saved);
});

test('the start of a server says that a mail account is loaded only when one is, and never that emails arrive', () => {
    const file = require('../../backend/core/paths').dataFile('emailConfig.json');
    const saved = fs.readFileSync(file, 'utf8');
    const start = () => { said = []; service.startEmail({ linkBase: () => '' }); return said.filter((line) => /mail account is loaded/.test(line)); };
    assert.deepEqual(start(), ['📧 A mail account is loaded. System Health shows whether the mail server accepts it']);
    fs.writeFileSync(file, JSON.stringify({ provider: 'custom', custom: {} }));
    assert.deepEqual(start(), ['⚠️ No mail account is loaded, so no email goes out. It is entered on the Mail Account page of the admin page']);
    assert.equal(said.length, 1, 'no account is no fault, so there is no error line');
    fs.writeFileSync(file, JSON.stringify({ provider: 'custom', custom: { user: 'made-up' } }));
    assert.equal(start().length, 1);
    assert.match(said[0], /^❌ Failed to init email service: Custom config missing/, 'half an account is one');
    fs.writeFileSync(file, saved);
    // both servers send emails, so both start with it
    for (const server of ['server.js', 'kioskServer.js']) {
        const code = fs.readFileSync(path.join(__dirname, '../../backend', server), 'utf8');
        assert.equal(code.split('emailService.startEmail({ linkBase: ').length, 2, server);
        assert.doesNotMatch(code, /Email service (not )?initialized successfully/);
    }
});

test('both servers link to the main server, at the address and with the scheme the main server has', () => {
    const adapters = { 'VMware Network Adapter VMnet1': '192.0.2.1', 'vEthernet (WSL)': '192.0.2.2', 'Local 5': '192.0.2.3', Ethernet: '192.0.2.4', 'Wi-Fi': '192.0.2.5', 'Wi-Fi 2': '192.0.2.6' };
    const codeOf = (server) => fs.readFileSync(path.join(__dirname, '../../backend', server), 'utf8').replace(/\r\n/g, '\n');
    const cut = (code, from, to) => { const at = code.indexOf(from); assert.ok(at >= 0, from); return code.slice(at, code.indexOf(to, at) + to.length); };
    // the server's own functions and the link it gives to startEmail, with stand ins for the PC around them
    const linkOf = (server, picker, { names, https, env }) => {
        const code = codeOf(server);
        const pc = vm.createContext({
            console: { log() {}, warn() {} }, process: { env, argv: [] }, localIP: 'localhost', certsDir: 'certs', sslOptions: https ? {} : null, PORT: server === 'server.js' ? Number(env.PORT) || 3000 : 3003,
            os: { networkInterfaces: () => Object.fromEntries(names.map((name) => [name, [{ family: 'IPv4', internal: false, address: adapters[name] }]])) },
            require: (name) => (name === './core/httpsCert' ? { loadOnly: (dir) => (dir === 'certs' && https ? {} : null) } : require(path.join(__dirname, '../../backend', name)))
        });
        return vm.runInContext(`${cut(code, 'function getAllNetworkIPs() {', '\n}')}\n${cut(code, 'function getSelectedIP() {', '\n}')}\n${cut(code, picker, '\n}')}\n(${cut(code, 'emailService.startEmail({ linkBase: ', '` });').slice(36, -4)})()`, pc);
    };
    const names = Object.keys(adapters);
    const orders = names.flatMap((first) => names.map((second) => [...new Set([first, second])])).concat([[], names, [...names].reverse()]);
    const before = process.env.PREFERRED_INTERFACE;
    try {
        for (const env of [{}, { PREFERRED_INTERFACE: 'local 5' }, { SERVER_IP: '192.0.2.1', PORT: '3350' }]) {
            if (env.PREFERRED_INTERFACE) process.env.PREFERRED_INTERFACE = env.PREFERRED_INTERFACE; else delete process.env.PREFERRED_INTERFACE;
            for (const https of [true, false]) for (const order of orders) {
                const main = linkOf('server.js', 'const addressNow = () => {', { names: order, https, env });
                assert.equal(linkOf('kioskServer.js', 'function pickAddressQuietly(', { names: order, https, env }), main, `${order} ${JSON.stringify(env)}`);
                assert.match(main, https ? /^https:/ : /^http:/);
                assert.ok(main.endsWith(env.PORT ? ':3350' : ':3000'), main);
            }
        }
        delete process.env.PREFERRED_INTERFACE;
        assert.equal(linkOf('kioskServer.js', 'function pickAddressQuietly(', { names, https: true, env: {} }), 'https://192.0.2.6:3000');
    } finally { if (before === undefined) delete process.env.PREFERRED_INTERFACE; else process.env.PREFERRED_INTERFACE = before; }
});
// <Jun Kai end>
