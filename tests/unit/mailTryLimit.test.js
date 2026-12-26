// Owner: Role 3, Jun Kai.
// Every email ends in a known time, whatever the mail server does (SILENT_MS and SENDING_MS in backend/features/email/service.js).
// The real mail library talks to a small mail server on 127.0.0.1 that is slow in one way each, and the two limits are made
// shorter here. The login and the photo are made up, and no email leaves the PC. Run: npm run test:unit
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

// so many times shorter: the tries that go through have plenty of room, so a busy PC does not end them
let faster = 10;
const limits = [];
const nodemailer = require('nodemailer'), createTransport = nodemailer.createTransport, timeout = AbortSignal.timeout;
nodemailer.createTransport = (options) => { limits.push(options.socketTimeout); return createTransport({ ...options, ignoreTLS: true, socketTimeout: options.socketTimeout / faster }); };
AbortSignal.timeout = (ms) => { limits.push(ms); return timeout.call(AbortSignal, ms / faster); };
const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// one for each connection, in the order they come: { end: ms before it answers to the whole email, never when null, step: ms before
// each other answer, drip: ms between lines of an answer to the sign in that has no last line, read: how many bytes it takes in 50 ms,
// all at once without it }. open, whole and closed are what the mail server saw
const ways = [];
const server = net.createServer((socket) => {
    const way = ways.shift(), { end = 0, step = 0, drip, read } = way, say = (text, ms) => setTimeout(() => { if (!socket.destroyed) socket.write(text + '\r\n'); }, ms);
    let body = false, tail = '', beat = null;
    way.open = true;
    socket.on('error', () => {});
    socket.on('close', () => { clearInterval(beat); way.closed = true; });
    socket.write('220 test\r\n');
    const take = (bytes) => {
        const said = String(bytes);
        if (body) {
            tail = (tail + said).slice(-5);
            if (tail !== '\r\n.\r\n') return;
            body = false;
            way.whole = true;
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
    // starts one try, and is back when its connection is there. end: how it went, once the mail server saw the connection close
    const send = async (way, start = () => visitor()) => {
        ways.push(way);
        const began = performance.now(), done = start().then(({ success }) => ({ success, ms: Math.round(performance.now() - began) }));
        while (!way.open) await nap(5);
        return { end: async () => { const { success, ms } = await done; for (let i = 0; i < 600 && !way.closed; i += 1) await nap(20); return { success, ms, whole: !!way.whole, closed: !!way.closed }; } };
    };
    const good = { success: true, ms: 0, whole: true, closed: true };
    assert.deepEqual({ ...await (await send({ end: 500 })).end(), ms: 0 }, good, 'a late answer is still in time');
    assert.deepEqual(limits, [service.SILENT_MS, service.SENDING_MS]);
    assert.deepEqual({ ...await (await send({}, () => visitor('big.jpg'))).end(), ms: 0 }, good, 'a photo of 10 MB on a line that is quick enough');

    faster = 60;
    await service.reloadEmailService();
    const SILENT = service.SILENT_MS / faster, SENDING = service.SENDING_MS / faster;
    const admin = () => service.sendAdminMail({ to: 'admin@example.test', subject: 'x', text: 'x', html: 'x' });
    const tries = [
        // the email was handed over whole and nothing came back: nobody can say whether it goes out
        ['silent after the email', { end: null }, visitor, SILENT, SENDING, true], ['silent, an email to an admin', { end: null }, admin, SILENT, SENDING, true],
        // no pause is long enough to count as silence
        ['each answer is late', { step: SILENT * 0.45 }, visitor, SENDING, SENDING + 6000, false], ['an answer that never ends', { drip: SILENT / 5 }, visitor, SENDING, SENDING + 6000, false],
        ['a photo of 10 MB on a slow line', { read: 32 * 1024 }, () => visitor('big.jpg'), SENDING, SENDING + 6000, false]
    ];
    const running = [];
    for (const [name, way, start, ...want] of tries) running.push([name, await send(way, () => start()), ...want]);
    for (const [name, { end }, least, most, whole] of running) {
        const is = await end();
        process.stderr.write(`# ${name}: ${is.ms} ms, ${faster} times shorter\n`);
        assert.ok(is.ms >= least - 60 && is.ms < most, `${name}: ${JSON.stringify(is)}`);
        assert.deepEqual({ ...is, ms: 0 }, { success: false, ms: 0, whole, closed: true }, name);
    }
    // what the count of the emails, the write of the end and a busy moment can add (visitorLimit.js)
    assert.ok(service.EMAIL_TRY_MS >= service.SENDING_MS + 15000, String(service.EMAIL_TRY_MS));
});
// <Jun Kai end>
