// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The HTTPS certificate of this PC (made by backend/core/httpsCert.js), from the command line:
//   npm run cert:show      what the certificate names, until when, and whether this PC trusts it
//   npm run cert:trust     this PC trusts its own certificate, so the browser stops warning and keeps the 3D tree files
//   npm run cert:untrust   takes that trust away again
//   npm run cert:renew     makes a new certificate now (restart the server after it)
// trust and untrust only change the certificate list of the signed in Windows user (Trusted Root Certification
// Authorities, current user), and Windows asks before every change. Both also take away the certificate that was in
// the repo until Dec 2026, because its key is public. --dry-run shows what would change without changing anything,
// and --port=<n> checks a server on another port than the one in backend/.env.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, 'backend', '.env'), quiet: true });
const httpsCert = require('../backend/core/httpsCert');
const paths = require('../backend/core/paths');

const SUBJECT = 'CN=RP Xperience Centre kiosk';
// sha256 of the public key of the certificate that was committed to the repo (its key is in the git history)
const LEAKED_KEYS = ['1b8cb47c67ee5cd2a22799383af5349cf449aeddea0c5bab8c95fbba17950700'];

const keyHash = (cert) => crypto.createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
const thumbprint = (cert) => cert.fingerprint.replace(/:/g, '').toUpperCase();

function saved() {
    try {
        const pem = fs.readFileSync(path.join(paths.CERTS, httpsCert.CERT_FILE), 'utf8');
        const key = fs.readFileSync(path.join(paths.CERTS, httpsCert.KEY_FILE), 'utf8');
        return { pem, cert: new crypto.X509Certificate(pem), problem: httpsCert.problemWith(pem, key) };
    } catch {
        return null;
    }
}

// does the running server hand out the saved certificate? The connection trusts only that certificate, so it works
// when the server hands it out ('same'), fails its certificate check when the server still has another one ('other'),
// and cannot connect at all when nothing runs there ('none')
const NOTHING_THERE = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'];
function served(port, pem) {
    return new Promise((done) => {
        const socket = tls.connect({ host: '127.0.0.1', port, servername: 'localhost', ca: pem }, () => {
            socket.end();
            done('same');
        });
        socket.setTimeout(4000, () => { socket.destroy(); done('none'); });
        socket.on('error', (error) => done(NOTHING_THERE.includes(error.code) ? 'none' : 'other'));
    });
}

// Windows PowerShell started from a PowerShell 7 window (or from a tool started there) inherits PowerShell 7's
// PSModulePath, loads the wrong certificate module and has no Cert: drive. Without the variable it uses its own folders.
function powershell(command, inherit) {
    const env = { ...process.env };
    delete env.PSModulePath;
    return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', env, stdio: inherit ? 'inherit' : 'pipe', windowsHide: !inherit });
}

// every certificate in the current user's Trusted Root list, as { thumbprint, cert }
function storeList() {
    const result = powershell("Get-ChildItem Cert:\\CurrentUser\\Root | ForEach-Object { $_.Thumbprint + ' ' + [Convert]::ToBase64String($_.RawData) }");
    if (result.status !== 0) throw new Error('could not read the certificate list: ' + (result.stderr || '').trim());
    return result.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
        const [print, data] = line.trim().split(' ');
        try { return { thumbprint: print, cert: new crypto.X509Certificate(Buffer.from(data, 'base64')) }; } catch { return null; }
    }).filter(Boolean);
}

// what trust changes: the leaked repo certificate and earlier certificates of this PC go, this PC's certificate comes in
function planTrust(items, current, leaked = LEAKED_KEYS) {
    const remove = [];
    for (const item of items) {
        if (leaked.includes(keyHash(item.cert))) remove.push({ thumbprint: item.thumbprint, why: 'the certificate that was in the repo (its key is public)' });
        else if (item.cert.subject === SUBJECT && item.thumbprint !== thumbprint(current)) remove.push({ thumbprint: item.thumbprint, why: 'an earlier certificate of this PC' });
    }
    return { remove, add: !items.some((item) => item.thumbprint === thumbprint(current)) };
}

// what untrust changes: the leaked repo certificate and every certificate of this PC go
function planUntrust(items, leaked = LEAKED_KEYS) {
    return items.filter((item) => leaked.includes(keyHash(item.cert)) || item.cert.subject === SUBJECT).map((item) => ({
        thumbprint: item.thumbprint,
        why: leaked.includes(keyHash(item.cert)) ? 'the certificate that was in the repo (its key is public)' : 'a certificate of this PC'
    }));
}

// only real thumbprints (40 hex characters) reach PowerShell
const removeCommand = (prints) => `Get-ChildItem Cert:\\CurrentUser\\Root | Where-Object { @(${prints.filter((p) => /^[0-9A-F]{40}$/i.test(p)).map((p) => `'${p.toUpperCase()}'`).join(',')}) -contains $_.Thumbprint } | Remove-Item`;
// the certificate goes to Windows as data (base64 of its DER form), so no file is written for it
function addCommand(base64) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error('not a certificate in base64');
    return "$c = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String('" + base64 + "')); " +
        "$s = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root', 'CurrentUser'); $s.Open('ReadWrite'); try { $s.Add($c) } finally { $s.Close() }";
}

function trusted(current) {
    const items = storeList();
    return { mine: items.some((item) => item.thumbprint === thumbprint(current)), leaked: items.some((item) => LEAKED_KEYS.includes(keyHash(item.cert))) };
}

async function ready(port) {
    const own = saved();
    if (!own) return fail('There is no certificate yet. Start the server once (it makes one), then run this again.');
    if (own.problem) return fail(`This certificate cannot be trusted: ${own.problem}. Run npm run cert:renew, restart the server, then run this again.`);
    const live = await served(port, own.pem);
    if (live === 'none') return fail(`Nothing answers on https://localhost:${port}. Start the server, then run this again.`);
    if (live === 'other') return fail('The server still hands out its previous certificate. Restart the server, then run this again.');
    return own;
}

function fail(message) {
    console.log(message);
    process.exitCode = 1;
    return null;
}

function windowsOnly() {
    if (process.platform === 'win32') return true;
    console.log('This command changes the Windows certificate list. On another system, add backend/certs/selfsigned.pem to the trusted certificates by hand.');
    process.exitCode = 1;
    return false;
}

function run(changes, dryRun, steps) {
    for (const change of changes) console.log(`  - ${change}`);
    if (dryRun) { console.log('Dry run: nothing was changed.'); return; }
    console.log('Windows asks before each change (the window can open behind this one).');
    for (const step of steps) powershell(step, true);
}

async function main() {
    const [command = 'show', ...rest] = process.argv.slice(2);
    const dryRun = rest.includes('--dry-run');
    const portArg = rest.find((a) => a.startsWith('--port='));
    const port = Number(portArg ? portArg.slice(7) : process.env.PORT) || 3000;

    if (command === 'renew') {
        const made = httpsCert.makeCert();
        httpsCert.save(paths.CERTS, made);
        console.log(`New certificate made for ${httpsCert.describe(made.cert)}.`);
        console.log('Restart the server, then run npm run cert:trust (it also takes away the trust of the previous one).');
        return;
    }
    if (command === 'show') {
        const own = saved();
        if (!own) return fail('There is no certificate yet. Start the server once (it makes one).');
        console.log(`Certificate for ${httpsCert.describe(own.pem)}`);
        console.log(`SHA-256 ${own.cert.fingerprint256}`);
        if (own.problem) console.log(`It cannot be trusted: ${own.problem}. Run npm run cert:renew and restart the server.`);
        const live = await served(port, own.pem);
        console.log({ none: `Nothing answers on https://localhost:${port}.`, same: `The server on port ${port} hands out this certificate.`, other: `The server on port ${port} still hands out its previous certificate (restart it).` }[live]);
        if (process.platform === 'win32') {
            const now = trusted(own.cert);
            console.log(now.mine ? 'This PC trusts it.' : 'This PC does not trust it yet (npm run cert:trust).');
            if (now.leaked) console.log('WARNING: this PC still trusts the certificate that was in the repo. Its key is public. Run npm run cert:trust or npm run cert:untrust to take it away.');
        }
        return;
    }
    if (command === 'trust') {
        if (!windowsOnly()) return;
        const own = await ready(port);
        if (!own) return;
        const plan = planTrust(storeList(), own.cert);
        if (!plan.remove.length && !plan.add) { console.log('This PC already trusts its certificate. Nothing to change.'); return; }
        run([...plan.remove.map((r) => `take away ${r.thumbprint}: ${r.why}`), ...(plan.add ? [`trust this PC's certificate ${thumbprint(own.cert)}`] : [])], dryRun,
            [...(plan.remove.length ? [removeCommand(plan.remove.map((r) => r.thumbprint))] : []), ...(plan.add ? [addCommand(own.cert.raw.toString('base64'))] : [])]);
        if (dryRun) return;
        const now = trusted(own.cert); // read again: a No in the Windows prompt leaves the list as it was
        console.log(now.mine ? 'Done: this PC trusts its certificate.' : 'This PC does NOT trust its certificate (the Windows prompt was refused or failed).');
        if (now.leaked) console.log('WARNING: the certificate that was in the repo is still trusted. Run this again and press Yes.');
        if (now.mine) console.log(`Close every Chrome window, open https://localhost:${port}/admin again, and the warning is gone.`);
        if (!now.mine || now.leaked) process.exitCode = 1;
        return;
    }
    if (command === 'untrust') {
        if (!windowsOnly()) return;
        const remove = planUntrust(storeList());
        if (!remove.length) { console.log('Nothing to take away.'); return; }
        run(remove.map((r) => `take away ${r.thumbprint}: ${r.why}`), dryRun, [removeCommand(remove.map((r) => r.thumbprint))]);
        if (dryRun) return;
        const left = planUntrust(storeList());
        console.log(left.length ? 'Some certificates are still trusted (the Windows prompt was refused or failed).' : 'Done: nothing of this server is trusted any more.');
        if (left.length) process.exitCode = 1;
        return;
    }
    fail('Use one of: show, trust, untrust, renew (with --dry-run or --port=<n>).');
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });

module.exports = { planTrust, planUntrust, keyHash, thumbprint, removeCommand, addCommand, LEAKED_KEYS, SUBJECT };
// <Jun Kai end>
