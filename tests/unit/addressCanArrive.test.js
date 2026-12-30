// Owner: Role 3, Jun Kai.
// Unit tests for the one rule that says whether an email to an address can ever arrive (backend/features/email/address.js and the same
// function in the page of the visitors, frontend/feedback/js/config.js). The mail library itself is asked about every address: it makes
// the email and says to whom it would go, and nothing is sent. A real address is never refused.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { domainToASCII } = require('url');
const nodemailer = require('nodemailer');
const { canArrive } = require('../../backend/features/email/address');
const { validateFeedbackSubmission } = require('../../backend/features/feedback/validationRules');

const ROOT = path.join(__dirname, '../..');
const PATTERN = require('../../backend/config/defaults/parametersConfig.json').validationRules.emailPattern;
const before = (address) => new RegExp(PATTERN).test(address); // what page and server asked before this rule
const sourceOf = (file) => /^function canArrive\([\s\S]*?^}$/m.exec(fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n'))[0];
const pageScript = fs.readFileSync(path.join(ROOT, 'frontend/feedback/js/config.js'), 'utf8').replace(/\r\n/g, '\n');
const page = vm.createContext({});
vm.runInContext([sourceOf('frontend/feedback/js/config.js'), /^function matchesConfiguredPattern\([\s\S]*?^}$/m.exec(pageScript)[0]].join('\n'), page);
const onPage = (address, pattern = PATTERN) => page.matchesConfiguredPattern(address, pattern);
const onServer = (address, emailPattern = PATTERN) => !validateFeedbackSubmission({ retention: 'longterm', userData: { name: 'Siti', email: address, pledge: 'x' } }, { emailPattern, pledgeTopicRequired: false, photoRequired: false }).errors.some(({ field }) => field === 'email');

const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
const sentTo = (to) => transport.sendMail({ from: 'kiosk@example.com', to, text: 'x' }).then(({ envelope }) => envelope.to, () => null);
// the library puts quotes around some names, and writes a domain in other letters the way the mail server wants it
const mailbox = (address) => { const at = address.lastIndexOf('@'); return `${address.slice(0, at).replace(/^"(.*)"$/, '$1')}@${domainToASCII(address.slice(at + 1)) || address.slice(at + 1)}`.toLowerCase(); };

const REAL = [
    'siti@gmail.com', 'siti.rahman@gmail.com', 's.i.t.i@gmail.com', 'siti+kiosk@gmail.com', 'siti+a+b.c@gmail.com', 'SITI@GMAIL.COM', 'Siti.Rahman@Outlook.com', 's@x.com', 'siti@hotmail.co.uk', 'siti@yahoo.com.sg',
    '24019242@myrp.edu.sg', 'tan_ah_kow@rp.edu.sg', 'ah-kow@sp.edu.sg', 'student.name@student.tp.edu.sg', 'e1234567@u.nus.edu', 'name@i.softbank.jp', 'parent@moe.gov.sg', 'a.b@cs.ox.ac.uk', 'x@mail.a.b.c.d.example.com', 'info@t.co',
    'na..me@docomo.ne.jp', 'name.@docomo.ne.jp', 'a...b..@ezweb.ne.jp', "o'neil@example.ie", 'mary-ann.o-brien@example.org', '_siti_@example.com', '-siti-@example.com', '1234567890@qq.com', '1@163.com', 'a!b#c$d%e@example.com',
    'user=name@example.com', 'user/name@example.com', 'x*y?z^w@example.com', 'curly{x}|y~z@example.com', '`tick`@example.com', 'a&b@example.com', '"quoted"@example.com', '"two..dots"@example.com', '"a,b"@example.com', `${'n'.repeat(64)}@example.com`,
    `${'reply'.repeat(15)}@example.com`, 'siti@rp.museum', 'siti@example.photography', 'siti@example.international', 'siti@xn--e1afmkfd.xn--p1ai', 'siti@xn--fsqu00a.xn--0zwm56d', 'siti@my--shop.com', 'siti@3m.com', 'siti@1and1.com', 'siti@163.com',
    'josé@example.com', 'müller@müller.de', '陈伟@example.com', '用户@例子.广告', 'иван@пример.рф', 'siti@пример.рф', 'ท@ไทย.ไทย', 'أحمد@مثال.مصر', 'siti@例子。公司.cn', 'siti@bücher.example', 'siti@my_company.example.com', `siti@${'d'.repeat(63)}.com`,
    'siti@[203.0.113.7]', 'siti@i❤.ws', 'siti@example.sg', 'nur.aisyah.binte.mohamed.ismail@example.com',
];
// who types one of these can be reached today, because the library leaves the extra sign out by itself
const ARRIVES_ANYWAY = ['siti@gmail.com.', 'siti@gmail.com,', 'siti@gmail.com;', 'siti@gmail.com.,', 'siti@gmail.com,.', '<siti@gmail.com>'];
// [address, what the library does with it: 'none' it finds no address in it, 'other' the email goes to somebody else, 'domain' it is
// handed to the mail server, and no such domain can be there]
const BROKEN = [
    ['name@gmail..com', 'none'], ['name@@gmail.com', 'refused before'], ['name@.gmail.com', 'none'], ['name@gmail...com', 'none'], ['name@mail..rp.edu.sg', 'none'], ['name@gmail.com..', 'none'], ['name@gmail.com..,', 'none'], ['name@..com', 'none'], ['.name@gmail.com', 'none'], ['..name@gmail.com', 'none'],
    ['na,me@gmail.com', 'other'], ['na;me@gmail.com', 'other'], ['name:x@gmail.com', 'other'], ['na(me)@gmail.com', 'other'], ['name@gmail,com.sg', 'other'], ['friend<name@gmail.com', 'other'], ['na\\me@gmail.com', 'none'], ['na[me@gmail.com', 'none'], ['na]me@gmail.com', 'none'], ['na"me@gmail.com', 'none'],
    ['name@gmail.com>', 'none'], ['name@gmail.com)', 'none'], ['name@gmail.com"', 'none'], ['name@gmail.com:25', 'none'], ['name@(gmail).com', 'none'], ['name@gmail;com.sg', 'other'], ['name@[gmail.com', 'none'], ['name@gmail!.com', 'domain'], ["name@gmail.com'", 'domain'], ['name@gmail.com/', 'domain'],
    ['name@gmail.com?', 'domain'], ['name@gm%61il.com', 'domain'], ['name@gmail+x.com', 'domain'], ['name@$gmail.com', 'domain'], ['name@gmail.com*', 'domain'], ['name@gmail.com!', 'domain'], ['name@gmail.c', 'domain'], ['name@gmail.c0m', 'domain'], ['name@gmail.123', 'domain'], ['name@192.168.1.1', 'domain'],
    ['name@gmail.com2', 'domain'], ['name@gmail.co_m', 'domain'], ['name@gmail.co-m', 'domain'], ['name@-gmail.com', 'domain'], ['name@gmail-.com', 'domain'], ['name@gmail.-com', 'domain'], ['name@rp.-edu.sg', 'domain'], [`name@${'d'.repeat(64)}.com`, 'domain'], [`name@${'mail.'.repeat(50)}com`, 'domain'], ['name@例子..广告', 'none'],
    ['name', 'refused before'], ['name@gmail', 'refused before'], ['name@gmail,com', 'refused before'], ['@gmail.com', 'refused before'], ['na me@gmail.com', 'refused before'], ['name@gmail. com', 'refused before'],
];

test('a real address goes through on the page and on the server, and the library sends the email to exactly this one', async () => {
    assert.ok(REAL.length >= 60 && new Set(REAL).size === REAL.length, `${REAL.length} real ones`);
    for (const address of REAL) {
        assert.deepEqual([onPage(address), onServer(address), canArrive(address), before(address)], [true, true, true, true], address);
        assert.deepEqual((await sentTo(address))?.map(mailbox), [mailbox(address)], address);
    }
    for (const address of ARRIVES_ANYWAY) {
        assert.deepEqual([onPage(address), onServer(address)], [true, true], address);
        assert.deepEqual(await sentTo(address), ['siti@gmail.com'], address);
    }
});

test('an address that can never be reached is refused on the page and on the server, and the library shows why', async () => {
    assert.ok(BROKEN.length >= 40 && new Set(BROKEN.map(([address]) => address)).size === BROKEN.length, `${BROKEN.length} broken ones`);
    for (const [address, why] of BROKEN) {
        assert.deepEqual([onPage(address), onServer(address), canArrive(address)], [false, false, false], address);
        assert.equal(before(address), why !== 'refused before', address);
        if (why === 'refused before') continue;
        const to = await sentTo(address), same = to?.length === 1 && mailbox(to[0]) === mailbox(address);
        assert.equal(to === null ? 'none' : same ? 'domain' : 'other', why, `${address} goes to ${to}`);
    }
});

test('page and server hold the same function, letter for letter', () => {
    assert.equal(sourceOf('frontend/feedback/js/config.js'), sourceOf('backend/features/email/address.js'));
});

test('the pattern of Kiosk Settings still counts, also one that cannot be read', () => {
    for (const [pattern, good, bad] of [['@rp\\.edu\\.sg$', 'siti@rp.edu.sg', 'siti@gmail.com'], ['(', 'siti@gmail.com', 'siti@gmail']]) {
        assert.deepEqual([onPage(good, pattern), onServer(good, pattern), onPage(bad, pattern), onServer(bad, pattern)], [true, true, false, false], pattern);
        assert.deepEqual([onPage('siti@@rp..edu.sg', '.'), onServer('siti@@rp..edu.sg', '.')], [false, false], 'a pattern that takes everything');
    }
});

test('an address that is stored already gets no email either, and the passport does not look for it', async () => {
    const { create, request } = require('./helpers/kioskRoutes'), kiosk = create();
    const service = require('../../backend/features/email/service'), kept = [], keep = { sendMail: async (mail) => { kept.push(mail.to); return { accepted: [mail.to], rejected: [] }; } };
    for (const [address, why] of [['siti@gmail..com', 'own'], ['na,me@gmail.com', 'own'], ['siti@gmail.com', undefined]]) assert.equal((await service.sendThankYouEmail('Siti', address, null, 'x', { previewTransport: keep })).why, why, address);
    assert.deepEqual(kept, ['siti@gmail.com']);
    for (const [email, status] of [['siti@gmail..com', 400], ['siti@gmail.com', 200]]) assert.equal((await request(kiosk, 'POST', '/api/feedback/visitor-passport', { body: { email } })).status, status, email);
    kiosk.remove();
});

test('what is no text is no address', () => {
    for (const odd of [undefined, null, '', ' ', 0, 7, {}, [], '@', '.', '<>', '<@>', '@.', 'a@', '@b']) assert.equal(canArrive(odd), false, JSON.stringify(odd));
});

test('a very long text is answered at once', () => {
    const started = performance.now();
    for (const text of [`${'a.'.repeat(50000)}@x.com`, `a@${'b.'.repeat(50000)}com`, `a@${'-'.repeat(100000)}`, '<'.repeat(100000), `"${'\\'.repeat(100000)}`]) assert.equal(canArrive(text), false);
    assert.equal(onServer(`!@!.${'!.'.repeat(40000)}@`), false);
    const ms = performance.now() - started;
    assert.ok(ms < 500, `${ms} ms`);
});
// <Jun Kai end>
