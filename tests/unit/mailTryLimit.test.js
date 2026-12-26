// Owner: Role 3, Jun Kai.
// Every email ends in a known time, whatever the mail server does (SILENT_MS and SENDING_MS in backend/features/email/service.js).
// The real mail library talks to a small mail server on 127.0.0.1 that is slow in one way each, and the two limits are made
// 120 times shorter here. The login and the photo are made up, and no email leaves the PC. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-limit-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
const db = require.resolve('../../backend/core/db');
require.cache[db] = { id: db, filename: db, loaded: true, exports: { get: (sql, params, done) => setImmediate(done, null, { n: 0 }), all: (sql, params, done) => setImmediate(done, null, []) } };
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = () => {};

const FASTER = 120, limits = [];
const nodemailer = require('nodemailer'), createTransport = nodemailer.createTransport, timeout = AbortSignal.timeout;
nodemailer.createTransport = (options) => { limits.push(options.socketTimeout); return createTransport({ ...options, ignoreTLS: true, socketTimeout: options.socketTimeout / FASTER }); };
AbortSignal.timeout = (ms) => { limits.push(ms); return timeout.call(AbortSignal, ms / FASTER); };

// way: { end: ms before it answers to the whole email, never when null, step: ms before each other answer, drip: ms between lines of an
// answer to the sign in that has no last line, read: how many bytes it takes in 50 ms, all at once without it }
let way = {};
const seen = { whole: 0, closed: 0 };
const server = net.createServer((socket) => {
    let body = false, tail = '', beat = null;
    const { end = 0, step = 0, drip, read } = way, say = (text, ms) => setTimeout(() => { if (!socket.destroyed) socket.write(text + '\r\n'); }, ms);
    socket.on('error', () => {});
    socket.on('close', () => { clearInterval(beat); seen.closed += 1; });
    socket.write('220 test\r\n');
    const take = (bytes) => {
        const said = String(bytes);
        if (body) {
            tail = (tail + said).slice(-5);
            if (tail !== '\r\n.\r\n') return;
            body = false;
            seen.whole += 1;
            if (end !== null) say('250 taken', end);
        } else if (/^EHLO/i.test(said)) say('250-test\r\n250 AUTH PLAIN', step);
        else if (/^AUTH/i.test(said)) {
            if (drip) beat = setInterval(() => { if (!socket.destroyed) socket.write('235-wait\r\n'); }, drip);
            else say('235 welcome', step);
        } else if (/^DATA/i.test(said)) { body = true; say('354 go on', step); }
        else if (/^QUIT/i.test(said)) socket.end('221 bye\r\n');
        else say('250 fine', step);
    };
    if (!read) return void socket.on('data', take);
    // a slow line: the email moves all the time, a little at a time
    beat = setInterval(() => { const bytes = socket.read(Math.min(read, socket.readableLength)); if (bytes) take(bytes); }, 50);
    socket.on('readable', () => {});
});
test.after(() => server.close());

test('a mail server that is late, silent, slow or never comes to an end: each try is over in the time that the page counts on', async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(at('emailConfig.json'), JSON.stringify({ provider: 'custom', senderEmail: 'kiosk@example.test', custom: { host: '127.0.0.1', port: server.address().port, secure: false, user: 'made up', pass: 'made up' } }));
    fs.mkdirSync(at('uploads/photos'), { recursive: true });
    fs.writeFileSync(at('uploads/photos/big.jpg'), crypto.randomBytes(10 * 1024 * 1024));
    const service = require('../../backend/features/email/service');
    const visitor = (photo) => service.sendThankYouEmail('Alex', 'alex@example.test', photo, 'I pledge to refill my bottle.', {});
    const send = async (how, start) => {
        way = how;
        const closed = seen.closed, whole = seen.whole, began = performance.now(), { success } = await start(), ms = performance.now() - began;
        for (const until = performance.now() + 9000; seen.closed === closed && performance.now() < until;) await new Promise((resolve) => setTimeout(resolve, 20));
        return { success, ms: Math.round(ms), whole: seen.whole - whole, closed: seen.closed - closed };
    };
    const good = await send({ end: 250 }, visitor);
    assert.deepEqual({ ...good, ms: 0 }, { success: true, ms: 0, whole: 1, closed: 1 }, 'an answer after 30 s is still in time');
    assert.deepEqual(limits, [service.SILENT_MS, service.SENDING_MS]);
    const SILENT = service.SILENT_MS / FASTER, SENDING = service.SENDING_MS / FASTER, tried = [];
    const ends = async (name, least, most, how, start) => {
        const { success, ms, whole, closed } = await send(how, start);
        tried.push(`${name} ${ms} ms`);
        assert.ok(success === false && ms >= least - 60 && ms < most + 900 && closed === 1, `${name}: ${JSON.stringify({ success, ms, whole, closed })}`);
        return whole;
    };
    // the email was handed over whole and nothing came back: nobody can say whether it goes out
    assert.equal(await ends('silent after the email', SILENT, SILENT, { end: null }, visitor), 1);
    assert.equal(await ends('silent, an email to an admin', SILENT, SILENT, { end: null }, () => service.sendAdminMail({ to: 'admin@example.test', subject: 'x', text: 'x', html: 'x' })), 1);
    // no pause is long enough to count as silence
    assert.equal(await ends('each answer is late', SENDING, SENDING, { step: SILENT * 0.7 }, visitor), 0);
    assert.equal(await ends('an answer that never ends', SENDING, SENDING, { drip: SILENT / 5 }, visitor), 0);
    assert.equal(await ends('a photo of 10 MB on a slow line', SENDING, SENDING, { read: 32 * 1024 }, () => visitor('big.jpg')), 0);
    const quick = await send({}, () => visitor('big.jpg'));
    assert.deepEqual({ ...quick, ms: 0 }, { success: true, ms: 0, whole: 1, closed: 1 }, 'the same photo on a line that is quick enough');
    process.stderr.write(`# ${tried.join(', ')}, 120 times shorter\n`);
    // what the count of the emails, the write of the end and a busy moment can add (visitorLimit.js)
    assert.ok(service.EMAIL_TRY_MS >= service.SENDING_MS + 15000, String(service.EMAIL_TRY_MS));
});
// <Jun Kai end>
