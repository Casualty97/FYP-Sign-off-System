// Owner: Role 3, Jun Kai.
// Unit tests for npm run cert:trust and cert:untrust (scripts/cert.js): what they take away from and add to the Windows
// certificate list, worked out on made up lists, so the real list of this PC is never read or changed here.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const selfsigned = require('selfsigned');
const httpsCert = require('../../backend/core/httpsCert');
const certCommand = require('../../scripts/cert');

const asItem = (pem) => {
    const cert = new crypto.X509Certificate(pem);
    return { thumbprint: certCommand.thumbprint(cert), cert };
};
// the library makes one that cannot be read about once in 65,000 times (see makeCert in backend/core/httpsCert.js)
function generate(...given) {
    for (;;) {
        const made = selfsigned.generate(...given);
        try { new crypto.X509Certificate(made.cert); return made; } catch { /* once more */ }
    }
}
const mine = () => asItem(httpsCert.makeCert({ addresses: [] }).cert);
const other = () => asItem(generate([{ name: 'commonName', value: 'Some other root' }], { days: 30, algorithm: 'sha256' }).cert);

test('trust: this PC\'s certificate is added, earlier ones of this PC and the leaked one are taken away, others stay', () => {
    const current = mine();
    const earlier = mine();
    const leaked = other();
    const unrelated = other();
    const plan = certCommand.planTrust([earlier, leaked, unrelated], current.cert, [certCommand.keyHash(leaked.cert)]);
    assert.equal(plan.add, true);
    assert.deepEqual(plan.remove.map((r) => r.thumbprint).sort(), [earlier.thumbprint, leaked.thumbprint].sort());
    assert.match(plan.remove.find((r) => r.thumbprint === leaked.thumbprint).why, /key is public/);
});

test('trust: nothing to do when this PC already trusts its certificate and nothing else of it is there', () => {
    const current = mine();
    const plan = certCommand.planTrust([current, other()], current.cert, []);
    assert.deepEqual(plan, { remove: [], add: false });
});

test('the leaked certificate is found by its key, so any certificate made on that key is taken away too', () => {
    const leakedPair = generate([{ name: 'commonName', value: '192.168.1.73' }], { days: 30 });
    const again = generate([{ name: 'commonName', value: 'another name' }], { days: 30, keyPair: { privateKey: leakedPair.private, publicKey: leakedPair.public } });
    const leakedKey = certCommand.keyHash(new crypto.X509Certificate(leakedPair.cert));
    const plan = certCommand.planTrust([asItem(again.cert)], mine().cert, [leakedKey]);
    assert.equal(plan.remove.length, 1);
});

test('untrust: every certificate of this PC and the leaked one are taken away, others stay', () => {
    const a = mine();
    const b = mine();
    const leaked = other();
    const unrelated = other();
    const remove = certCommand.planUntrust([a, b, leaked, unrelated], [certCommand.keyHash(leaked.cert)]);
    assert.deepEqual(remove.map((r) => r.thumbprint).sort(), [a.thumbprint, b.thumbprint, leaked.thumbprint].sort());
});

test('the leaked key in the script is the one of the certificate that was committed (sha256 of its public key)', () => {
    assert.deepEqual(certCommand.LEAKED_KEYS, ['1b8cb47c67ee5cd2a22799383af5349cf449aeddea0c5bab8c95fbba17950700']);
});

test('the Windows commands only name thumbprints and the given file', () => {
    const good = 'ab'.repeat(20);
    assert.equal(certCommand.removeCommand([good, "CD34'; Remove-Item C:\\ -Recurse #"]),
        `Get-ChildItem Cert:\\CurrentUser\\Root | Where-Object { @('${good.toUpperCase()}') -contains $_.Thumbprint } | Remove-Item`);
    const der = new crypto.X509Certificate(httpsCert.makeCert({ addresses: [] }).cert).raw.toString('base64');
    assert.ok(certCommand.addCommand(der).includes(`FromBase64String('${der}')`));
    assert.match(certCommand.addCommand(der), /X509Store\]::new\('Root', 'CurrentUser'\)/);
    assert.throws(() => certCommand.addCommand("AAAA'); Remove-Item C:\\ -Recurse #"), /not a certificate/);
});
// <Jun Kai end>
