// Owner: Role 3, Jun Kai.
// The state of the mail account, read from its settings file alone: no login and no database, so it is quick enough for
// every sign off. The codes are explained in docs/features/email.md. No value of the file ever leaves this module.
// <Jun Kai start>
const { getEmailConfig, emailConfigState, emailConfigMark } = require('./configStore');

// What a login of each provider needs. buildTransport (service.js) goes by the same list
const NEEDS = { gmail: ['user', 'pass'], outlook: ['user', 'pass'], custom: ['host', 'port', 'user', 'pass'] };
const providerOf = (cfg) => String(cfg.provider || '').toLowerCase();
// the parts of a login that are not there, or null for a provider the kiosk does not know
function missingIn(cfg) {
    const provider = providerOf(cfg);
    return Object.hasOwn(NEEDS, provider) ? NEEDS[provider].filter((part) => !cfg[provider]?.[part]) : null;
}
// a provider, a port and a sender are no account: the file of a new kiosk has the first two
const holdsNothing = (cfg) => Object.keys(NEEDS).every((provider) => ['user', 'pass', 'host'].every((part) => !cfg[provider]?.[part]));

function look() {
    const cfg = getEmailConfig();
    const file = emailConfigState(); // of the read just now
    if (file === 'gone') return 'gone';
    const missing = ['ok', 'missing'].includes(file) ? missingIn(cfg) : null;
    if (!missing) return 'unreadable';
    if (!missing.length) return 'set';
    return holdsNothing(cfg) ? 'not-set-up' : 'incomplete';
}

// not-set-up, gone, unreadable, incomplete or set. The file is only read again when it is another one now. A file that is
// not there or cannot be read is tried again each time, because it can be fine again without a change
let last = { mark: null, code: null };
let letGo = () => {}; // service.js drops the login it holds once the file holds none, also when no email asks for one
const whenEmpty = (run) => { letGo = run; };
function ofFile() {
    const mark = emailConfigMark(); // before the read, so a save during it counts the next time
    if (mark !== null && last.mark === mark && last.code !== 'unreadable') return last.code;
    const code = look();
    if (code === 'not-set-up') letGo();
    last = { mark, code: code === 'gone' && last.code === 'not-set-up' ? last.code : code }; // a file without an account is no loss
    return last.code;
}

// The two email switches for the page of the visitors: off while no mail account is set up, so that it promises no email.
// The saved switches stay as they are
const flagsForVisitors = (flags) => (ofFile() === 'not-set-up' ? { ...flags, thankYouEmailEnabled: false, badgeEmailEnabled: false } : flags);

module.exports = { ofFile, whenEmpty, flagsForVisitors, missingIn, providerOf, NEEDS };
// <Jun Kai end>
