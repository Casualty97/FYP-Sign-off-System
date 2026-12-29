// Owner: Role 3, Jun Kai.
// Unit tests for the HTTPS certificate of a PC (backend/core/httpsCert.js): it is made when there is none, kept while
// it is good, and replaced when it is in the old form, about to run out or has the wrong key. Only temp folders are
// written.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const forge = require('node-forge');
const selfsigned = require('selfsigned');
const httpsCert = require('../../backend/core/httpsCert');

const quiet = { log() {}, warn() {} };
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-cert-'));
const files = (dir) => ({ cert: fs.readFileSync(path.join(dir, httpsCert.CERT_FILE), 'utf8'), key: fs.readFileSync(path.join(dir, httpsCert.KEY_FILE), 'utf8') });
const write = (dir, pair) => {
    fs.writeFileSync(path.join(dir, httpsCert.CERT_FILE), pair.cert);
    fs.writeFileSync(path.join(dir, httpsCert.KEY_FILE), pair.key);
};

test('a PC with no certificate gets one that names localhost and its addresses, is not a certificate authority and lasts 825 days', () => {
    const dir = path.join(tempDir(), 'certs');
    const made = httpsCert.loadOrMake(dir, quiet);
    assert.ok(made);
    assert.deepEqual(files(dir), { cert: made.cert, key: made.key });
    const cert = new crypto.X509Certificate(made.cert);
    assert.equal(cert.ca, false);
    assert.match(cert.subjectAltName, /^DNS:localhost, IP Address:127\.0\.0\.1, IP Address:0:0:0:0:0:0:0:1/);
    assert.equal(cert.checkHost('localhost'), 'localhost');
    assert.equal(cert.checkIP('127.0.0.1'), '127.0.0.1');
    assert.equal(cert.checkHost('example.com'), undefined);
    assert.ok(cert.checkPrivateKey(crypto.createPrivateKey(made.key)));
    const days = (Date.parse(cert.validTo) - Date.now()) / 86400000;
    assert.ok(days > 820 && days <= 825, `valid for ${days} days`);
    assert.deepEqual(fs.readdirSync(dir).sort(), [httpsCert.KEY_FILE, httpsCert.CERT_FILE].sort()); // no temp files left
});

// what the library does by chance about once in 65,000 times: a serial number that starts with two zero bytes
function badSerials(t, times) {
    const real = forge.random.getBytesSync;
    const drawn = [];
    t.mock.method(forge.random, 'getBytesSync', (count) => {
        if (count !== 9 || drawn.length >= times) return real.call(forge.random, count);
        drawn.push(count);
        return '\x00\x00' + 'x'.repeat(7);
    });
    return drawn;
}

test('a certificate that no program can read is made again, so a new PC does not start on plain http', (t) => {
    const drawn = badSerials(t, 2);
    assert.throws(() => new crypto.X509Certificate(selfsigned.generate([], { days: 30 }).cert), /illegal padding/, 'the library made a bad one');
    const dir = path.join(tempDir(), 'certs');
    const said = [];
    const made = httpsCert.loadOrMake(dir, { log: (line) => said.push(line), warn: (line) => said.push(line) });
    assert.equal(drawn.length, 2, 'the kiosk got a bad one too');
    assert.ok(made, said.join(' '));
    assert.equal(httpsCert.problemWith(files(dir).cert, files(dir).key), '');
    assert.match(said.join(' '), /New HTTPS certificate made for localhost/);
});

test('a library that only makes bad ones does not hold up the start: the server says that it runs on http', (t) => {
    badSerials(t, 100);
    const said = [];
    assert.equal(httpsCert.loadOrMake(path.join(tempDir(), 'certs'), { log() {}, warn: (line) => said.push(line) }), null);
    assert.match(said.join(' '), /Running in HTTP mode/);
});

test('the addresses given are named too', () => {
    const cert = new crypto.X509Certificate(httpsCert.makeCert({ addresses: ['192.168.1.20'] }).cert);
    assert.equal(cert.checkIP('192.168.1.20'), '192.168.1.20');
});

test('a good certificate is kept as it is at the next start', () => {
    const dir = tempDir();
    const first = httpsCert.loadOrMake(dir, quiet);
    const second = httpsCert.loadOrMake(dir, quiet);
    assert.equal(second.cert, first.cert);
    assert.equal(second.key, first.key);
});

test('the old form (a certificate authority that names no address) is replaced', () => {
    const dir = tempDir();
    let old;
    do old = selfsigned.generate([{ name: 'commonName', value: '192.168.1.73' }], { days: 365, keySize: 2048 });
    while (httpsCert.problemWith(old.cert, old.private) === 'it cannot be read');
    write(dir, { cert: old.cert, key: old.private });
    assert.match(httpsCert.problemWith(old.cert, old.private), /old form/);
    const made = httpsCert.loadOrMake(dir, quiet);
    assert.notEqual(made.cert, old.cert);
    assert.equal(files(dir).cert, made.cert);
    assert.equal(httpsCert.problemWith(made.cert, made.key), '');
});

test('a certificate that runs out within 30 days is replaced', () => {
    const dir = tempDir();
    const soon = httpsCert.makeCert({ days: 10 });
    write(dir, soon);
    assert.match(httpsCert.problemWith(soon.cert, soon.key), /runs out/);
    assert.notEqual(httpsCert.loadOrMake(dir, quiet).cert, soon.cert);
});

test('a certificate with a key that does not belong to it is replaced', () => {
    const dir = tempDir();
    const a = httpsCert.makeCert();
    const b = httpsCert.makeCert();
    write(dir, { cert: a.cert, key: b.key });
    assert.match(httpsCert.problemWith(a.cert, b.key), /key does not belong/);
    const made = httpsCert.loadOrMake(dir, quiet);
    assert.equal(httpsCert.problemWith(made.cert, made.key), '');
});

test('another program holds the old files for a moment: the new certificate is saved all the same', (t) => {
    const dir = tempDir();
    write(dir, httpsCert.makeCert({ days: 10 }));
    const rename = fs.renameSync;
    let refused = 0;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (refused % 4 < 3) { refused++; throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); }
        rename(from, to);
        refused++; // only when it worked: Windows itself can refuse it too, and then it is tried again
    });
    const warnings = [];
    const made = httpsCert.loadOrMake(dir, { log() {}, warn: (m) => warnings.push(m) });
    assert.deepEqual(warnings, []);
    assert.equal(refused, 8, 'three refusals for each of the two files');
    assert.deepEqual(files(dir), { key: made.key, cert: made.cert });
    assert.deepEqual(fs.readdirSync(dir).sort(), [httpsCert.CERT_FILE, httpsCert.KEY_FILE].sort(), 'no temporary file stays');
});

test('when no certificate can be saved the server runs on plain http (null), nothing is thrown', () => {
    const blocker = path.join(tempDir(), 'not-a-folder');
    fs.writeFileSync(blocker, 'x');
    const warnings = [];
    assert.equal(httpsCert.loadOrMake(path.join(blocker, 'certs'), { log() {}, warn: (m) => warnings.push(m) }), null);
    assert.match(warnings[0], /HTTP mode/);
});

test('the kiosk server only reads: the saved pair, or null when there is none, and it never writes', () => {
    const dir = tempDir();
    assert.equal(httpsCert.loadOnly(dir), null);
    assert.deepEqual(fs.readdirSync(dir), []);
    const made = httpsCert.loadOrMake(dir, quiet);
    const read = httpsCert.loadOnly(dir);
    assert.equal(read.cert.toString(), made.cert);
    assert.equal(read.key.toString(), made.key);
});

test('namesAddress tells whether the certificate names an address, for the warning at the start', () => {
    const made = httpsCert.makeCert({ addresses: ['192.168.11.1'] });
    assert.equal(httpsCert.namesAddress(made.cert, '192.168.11.1'), true);
    assert.equal(httpsCert.namesAddress(made.cert, '127.0.0.1'), true);
    assert.equal(httpsCert.namesAddress(made.cert, 'localhost'), true);
    assert.equal(httpsCert.namesAddress(made.cert, '192.168.0.7'), false, 'a network the PC joined after the certificate was made');
    assert.equal(httpsCert.namesAddress('not a certificate', '192.168.0.7'), false);
});
// <Jun Kai end>
