// Owner: Role 3, Jun Kai.
// What a failed mail check means, in the words of the checks (health/checks.js). The words are saved with the incident,
// and they decide which steps staff get (aiops/playbooks.js): a new password helps only when the sign in is refused.
// Only codes and the number of the server's answer are read, never its text, because that can hold the login. A server
// that cannot be reached says nothing about the password, and the other way round. Tests: tests/unit/mailFault.test.js.
// <Jun Kai start>
const FAULTS = {
    refused: 'Cannot log in to the mail server',
    unreachable: 'Cannot reach the mail server',
    later: 'The mail server asks to try again later',
    certificate: "The mail server's certificate was not accepted",
    other: 'The mail check failed'
};
const REACH = ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'];
// too old, not valid yet (also when the clock of this PC is wrong), or not trusted. TLS says it with a code of its own
const isCertificate = (code) => /^(?:CERT_|ERR_TLS_CERT_)|SELF_SIGNED_CERT|^UNABLE_TO_(?:GET_ISSUER|VERIFY_LEAF)/.test(String(code || ''));

// error: the one of the mail library (nodemailer). originalCode is the code of the system under it
function mailFault(error) {
    const { code, originalCode, responseCode } = error || {};
    if ([code, originalCode].some(isCertificate)) return 'certificate';
    // 400 to 499 means "try again later" in the language of mail servers, also as the answer to a sign in. 432 is the one
    // that asks for another way to sign in
    if (responseCode >= 400 && responseCode < 500 && responseCode !== 432) return 'later';
    // 535 and 534 are about the login. The other numbers, for example 504, 530 and 538, are about how the kiosk connects
    if (code === 'EAUTH' && [534, 535].includes(responseCode)) return 'refused';
    // the server was reached, but not with the kind of connection that this port wants
    if (/^ERR_SSL_/.test(String(originalCode || code || ''))) return 'other';
    return REACH.includes(code) && !responseCode ? 'unreachable' : 'other';
}

// Which half of a try to send failed: the login with all that comes before it, or the email itself. No code counts as the email: that
// can cost one needless way to the technical team, but it never says "nothing to repair"
const failedHalf = ({ code, originalCode } = {}) => (['EAUTH', 'ENOAUTH', 'ETLS', 'EPROTOCOL', 'EPROXY', ...REACH].includes(code) || [code, originalCode].some(isCertificate) ? 'login' : 'email');

module.exports = { mailFault, failedHalf, FAULTS };
// <Jun Kai end>
