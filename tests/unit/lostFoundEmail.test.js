// Owner: Role 3, Jun Kai.
// Unit tests for the email that staff get about a Lost & Found report, and for the line about the mail account at the start
// of a server (startEmail in backend/features/email/service.js). A report goes through the real route, and the emails are
// only collected (helpers/kioskRoutes.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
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

test('neither the contact of the visitor nor the photo is in the email', async () => {
    service.startEmail({ linkBase: () => 'https://10.1.2.3:3350' });
    const mail = await emailFor({ ...REPORT, itemPhotoDataUrl: PHOTO, itemPhotoName: 'umbrella.png' });
    assert.equal(mail.attachments, undefined);
    for (const secret of ['private.person', '81234567', mail.photo, path.basename(mail.photo), 'base64']) assert.ok(!JSON.stringify(mail.text + mail.html + mail.subject).includes(secret), secret);
});

test('without an address the email has the words and no link', async () => {
    for (const linkBase of [() => '', () => { throw new Error('no network'); }]) {
        service.startEmail({ linkBase });
        const mail = await emailFor(REPORT);
        assert.ok(mail.text.endsWith(`The contact of the visitor is ${WORDS}`), mail.text);
        assert.doesNotMatch(mail.html, /<a |href/);
    }
});

test('the start of a server says that a mail account is loaded only when one is, and never that emails arrive', () => {
    const file = require('../../backend/core/paths').dataFile('emailConfig.json');
    const saved = fs.readFileSync(file, 'utf8');
    const start = () => { said = []; service.startEmail({ linkBase: () => '' }); return said.filter((line) => /mail account is loaded/.test(line)); };
    assert.deepEqual(start(), ['📧 A mail account is loaded. System Health shows whether the mail server accepts it']);
    fs.writeFileSync(file, JSON.stringify({ provider: 'custom', custom: {} }));
    assert.deepEqual(start(), ['⚠️ No mail account is loaded, so no email goes out. It is entered on the Mail Account page of the admin page']);
    fs.writeFileSync(file, saved);
    // both servers send emails, so both start with it
    for (const server of ['server.js', 'kioskServer.js']) {
        const code = fs.readFileSync(path.join(__dirname, '../../backend', server), 'utf8');
        assert.equal(code.split('emailService.startEmail({ linkBase: ').length, 2, server);
        assert.doesNotMatch(code, /Email service (not )?initialized successfully/);
    }
});
// <Jun Kai end>
