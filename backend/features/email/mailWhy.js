// Owner: Role 3, Jun Kai.
// Why the email of a sign off did not go out: one word of the fixed list below, kept in submission_traces.email_why (trace/emailWhy.js).
// The word is made from the codes of the error. The text of the mail server is only compared with two patterns and never kept or shown,
// because it can hold the address of the visitor. Every page gets its sentence from here, and the guide of a burst (maintenance/burst.js)
// uses the same words, so two pages never give two reasons for one email. No word: why is not known.
// Tests: tests/unit/mailWhy.test.js. <Jun Kai start>
const { mailFault, failedHalf } = require('./mailFault');

// what the mail check says in the same words (maintenance/burstRules.js)
const SAID = {
    refused: 'The mail server refused the login', unreachable: 'The mail server could not be reached',
    later: 'The mail server asked to try again later', certificate: 'The certificate of the mail server was not accepted'
};
const ACCOUNT = (admin) => (admin ? 'First look on the Mail Account page whether the login works now.' : 'First ask a system admin whether the login on the Mail Account page works now.');
const ADDRESS = (admin, page) => `Sending it again to the same address ends the same way. ${admin ? 'Look' : 'Ask a system admin to look'} on the ${page} page whether the address is right.`;
// word: [what happened, what to do before it is sent again]
const WORDS = {
    refused: [SAID.refused, ACCOUNT], certificate: [SAID.certificate, ACCOUNT],
    login: ['The login to the mail server did not work', ACCOUNT], account: ['The kiosk had no working mail account', ACCOUNT],
    unreachable: [SAID.unreachable, () => 'First look whether the server PC has internet.'],
    lost: ['The connection to the mail server was lost before the server had the whole email', () => 'First look whether the server PC has internet.'],
    slow: ['The mail server took too long, so the kiosk stopped the try', () => 'First look whether the server PC has internet.'],
    later: [SAID.later, () => 'Wait an hour after that try before you send it again.'],
    day: ['The mail server said that its daily limit for emails is reached', () => 'Wait until the day after that try before you send it again.'],
    address: ['The mail server did not accept the address of the visitor', ADDRESS], own: ['The address of the visitor is not a valid email address', ADDRESS],
    no: ['The mail server did not accept this email', () => 'Sending it again can end the same way.'],
    limit: ['The limit of the kiosk for visitor emails was reached', () => 'It can go out once fewer emails were sent in the past 24 hours.'],
    share: ['One device had used its half of the visitor emails, and this one came from it', () => 'It can go out when you send it from another device.'],
    off: ['Both visitor emails were switched off in Kiosk Settings', null],
    unsure: ['The whole email was on its way, but the answer of the mail server did not come', () => 'First ask the visitor whether the email arrived, also in the spam folder. If you send it again without asking, it can arrive twice.']
};
const wordOf = (value) => (typeof value === 'string' && Object.hasOwn(WORDS, value) ? value : null);

// an address that is not taken for good: the server said 5.1.x about it (5.1.0, 5.1.7, 5.1.8 and 5.1.20 can be about the sender), or the mail
// library itself found that it is none. In the text of the error, or in the line of the log about it
const REFUSED = /(?:^|: (?:Error: )?)Can't send mail - (?:all recipients were rejected: 5\d\d[ -]5\.1\.(?:[1-69]|10)\b|none of the recipients is (a valid address))/;
const addressOf = (text) => { const found = REFUSED.exec(String(text || '')); return found && (found[1] ? 'own' : 'address'); };
// the mail server says itself for how long it takes no emails. An address can hold the same words, so it is left out
const holdOf = ({ message, responseCode }) => (responseCode && /\bdaily\b[^.\n]{0,40}\b(?:limit|quota)\b/i.test(String(message).replace(/\S+@\S+/g, '')) ? 'day' : responseCode === 421 ? 'hour' : null);

// error: the one of the mail library. begun, whole: how far the email came (watch)
function whyOf(error, { begun = false, whole = false } = {}) {
    if (!error) return null;
    if (whole && !error.responseCode) return 'unsure';
    if (error.code === 'EABORT') return 'slow';
    const fault = mailFault(error);
    if (holdOf(error) === 'day') return 'day'; // also after a 4xx, so before "later"
    const address = addressOf(error.message);
    if (address) return address;
    if (fault === 'unreachable') return !begun ? fault : error.code === 'ETIMEDOUT' ? 'slow' : 'lost';
    if (fault !== 'other') return fault;
    const half = failedHalf(error); // by its code alone. Once the email has begun, the login had worked, whatever the code is
    return half === 'login' && !begun ? 'login' : error.responseCode >= 500 ? 'no' : half === 'login' ? 'lost' : null;
}

// How far one email came. The mail library makes the email only after the login (begun). It reads it to the end only after the server said
// that it takes the text (whole). So when the end was not read, the server cannot have the email. When it was read, parts can still be on their way. stages: an object for this one email
const watch = (transporter) => {
    if (typeof transporter?.use === 'function') transporter.use('stream', (mail, done) => {
        const stages = mail.data.stages;
        try {
            if (stages) mail.message.processFunc((stream) => { stages.begun = true; stream.once('end', () => { stages.whole = true; }); return stream; });
        } catch { /* the email goes out all the same, and why it failed stays not known */ }
        done();
    });
    return transporter;
};

const said = (word) => (wordOf(word) ? `${WORDS[word][0]}.` : null);
// page: the one that lists this sign off, Feedback or Archived Feedback
const next = (word, admin = false, page = 'Feedback') => (wordOf(word) && WORDS[word][1] ? WORDS[word][1](admin, page) : null);
module.exports = { whyOf, wordOf, addressOf, holdOf, watch, said, next, SAID, WORDS: Object.keys(WORDS) };
// <Jun Kai end>
