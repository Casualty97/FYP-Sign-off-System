// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The HTTPS certificate of this PC. It is made on the PC itself at the first start and never goes into git, so its
// key stays on the PC. A browser only accepts a certificate that names the address it opened, so this one names
// localhost, 127.0.0.1, ::1 and the PC's own network addresses. It is not a certificate authority, so a PC that trusts
// it only trusts this server and nothing else. A saved certificate that is about to run out, or one in the old form
// (a certificate authority that names no address, as the previous one did), is replaced at the start.
// Only the main server (server.js) makes or replaces the certificate. The kiosk server only reads it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { writeAtomic } = require('./jsonFile');

const CERT_FILE = 'selfsigned.pem';
const KEY_FILE = 'selfsigned.key';
const DAYS = 825;
const RENEW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function ownAddresses() {
    const found = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const item of list || []) {
            if ((item.family === 'IPv4' || item.family === 4) && !item.internal && !found.includes(item.address)) found.push(item.address);
        }
    }
    return found;
}

// why a saved certificate cannot be used, or '' when it can
function problemWith(certPem, keyPem, now = Date.now()) {
    let cert;
    try { cert = new crypto.X509Certificate(certPem); } catch { return 'it cannot be read'; }
    if (cert.ca) return 'it is in the old form (a certificate authority)';
    if (!/(^|, )DNS:localhost(,|$)/.test(cert.subjectAltName || '')) return 'it does not name localhost';
    if (Date.parse(cert.validTo) - now < RENEW_DAYS * DAY_MS) return 'it runs out within ' + RENEW_DAYS + ' days';
    try {
        if (!cert.checkPrivateKey(crypto.createPrivateKey(keyPem))) return 'its key does not belong to it';
    } catch { return 'its key cannot be read'; }
    return '';
}

const readable = (certPem) => { try { return !!new crypto.X509Certificate(certPem); } catch { return false; } };

function makeCert({ days = DAYS, addresses = ownAddresses() } = {}) {
    const selfsigned = require('selfsigned');
    const names = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }, { type: 7, ip: '::1' }, ...addresses.map((ip) => ({ type: 7, ip }))];
    const make = () => selfsigned.generate([{ name: 'commonName', value: 'RP Xperience Centre kiosk' }], {
        days,
        keySize: 2048,
        algorithm: 'sha256',
        extensions: [
            { name: 'basicConstraints', cA: false, critical: true },
            { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
            { name: 'extKeyUsage', serverAuth: true },
            { name: 'subjectAltName', altNames: names }
        ]
    });
    // The library picks a random serial number, and about once in 65,000 times one that no program accepts (two zero bytes
    // in front). The server would run on plain http until its next start, where a tablet gets no camera. So: once more
    let pems = make();
    for (let more = 5; more > 0 && !readable(pems.cert); more--) pems = make();
    return { key: pems.private, cert: pems.cert };
}

// each file is written under a temporary name first and then renamed, so the kiosk server never reads half a file.
// writeAtomic tries again for a moment when a virus scanner holds the old file, or the server would run on plain http
function save(certsDir, made) {
    fs.mkdirSync(certsDir, { recursive: true });
    for (const [file, text] of [[KEY_FILE, made.key], [CERT_FILE, made.cert]]) writeAtomic(path.join(certsDir, file), text);
}

function describe(certPem) {
    const cert = new crypto.X509Certificate(certPem);
    const names = (cert.subjectAltName || '').replace(/DNS:|IP Address:/g, '').replace('0:0:0:0:0:0:0:1', '::1');
    return names + ' (until ' + new Date(cert.validTo).toDateString() + ')';
}

// does the certificate name this address? A browser that opens https://<address> warns when it does not, for example
// after the PC moved to another network. The server only says so at the start: a new certificate would drop the trust
// this PC gave the old one (npm run cert:trust), so it is never made for this reason
function namesAddress(certPem, address) {
    if (!address || address === 'localhost') return true;
    try {
        return new crypto.X509Certificate(certPem).checkIP(address) !== undefined;
    } catch {
        return false;
    }
}

// { key, cert } for https.createServer, or null when there is no certificate (the server then runs on plain http)
function loadOrMake(certsDir, log = console) {
    const certPath = path.join(certsDir, CERT_FILE);
    const keyPath = path.join(certsDir, KEY_FILE);
    try {
        if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
            const saved = { key: fs.readFileSync(keyPath, 'utf8'), cert: fs.readFileSync(certPath, 'utf8') };
            const problem = problemWith(saved.cert, saved.key);
            if (!problem) {
                log.log('🔒 HTTPS certificate for ' + describe(saved.cert));
                return saved;
            }
            log.log('🔒 The HTTPS certificate in certs/ is replaced: ' + problem);
        }
        const made = makeCert();
        save(certsDir, made);
        log.log('🔒 New HTTPS certificate made for ' + describe(made.cert));
        return made;
    } catch (error) {
        log.warn('⚠️  No HTTPS certificate (' + error.message + '). Running in HTTP mode.');
        return null;
    }
}

// the kiosk server: the saved files as they are, or null
function loadOnly(certsDir) {
    try {
        return { key: fs.readFileSync(path.join(certsDir, KEY_FILE)), cert: fs.readFileSync(path.join(certsDir, CERT_FILE)) };
    } catch {
        return null;
    }
}

module.exports = { loadOrMake, loadOnly, problemWith, makeCert, save, describe, namesAddress, CERT_FILE, KEY_FILE, DAYS, RENEW_DAYS };
// <Jun Kai end>
