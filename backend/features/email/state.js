// Owner: Role 3, Jun Kai.
// The state of the mail account. ofFile() reads its settings file alone, quick enough for every sign off. current() adds the
// newest answer of the mail check. The codes: docs/features/email.md. No value of the file ever leaves this module.
// <Jun Kai start>
const { FAULTS } = require('./mailFault');
const store = () => require('./configStore'); // when it is needed: the words below are asked for without any file too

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
    const cfg = store().getEmailConfig();
    const file = store().emailConfigState(); // of the read just now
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
    const mark = store().emailConfigMark(); // before the read, so a save during it counts the next time
    if (mark !== null && last.mark === mark && last.code !== 'unreadable') return last.code;
    const code = look();
    if (code === 'not-set-up') letGo();
    last = { mark, code: code === 'gone' && last.code === 'not-set-up' ? last.code : code }; // a file without an account is no loss
    return last.code;
}

// The two email switches for the page of the visitors: off while no mail account is set up, so that it promises no email.
// The saved switches stay as they are
const flagsForVisitors = (flags) => (ofFile() === 'not-set-up' ? { ...flags, thankYouEmailEnabled: false, badgeEmailEnabled: false } : flags);

// The words of each code, the same on every page. Saved incidents and visitor checks hold them, so they stay as they are
const WORDS = {
    'not-set-up': 'Mail is not set up', gone: 'The saved mail account is gone', unreadable: 'The saved mail account cannot be read',
    incomplete: 'The saved mail account is not complete', 'not-checked': 'Not checked yet', 'too-old': 'Not checked recently', ready: 'Ready to send', 'not-sent': 'The login works, but the newest visitor emails were not sent', ...FAULTS
};
const FILE_FAULTS = ['gone', 'unreadable', 'incomplete'];
const isFault = (code) => code === 'not-sent' || FILE_FAULTS.includes(code) || Object.hasOwn(FAULTS, code);

// The newest answer of the mail check (health/checks.js), for the file it was about. nr: the order they began in, a slow one can end last
// Many logins can make the mail server lock the account. So with the same answer again (again: how often) the next login waits 1, 5 and then 15 minutes, for every page. Another answer, another account, a test email that went out and a quiet time start with a minute again. The checks in the background do not count, and no login to a server that cannot be reached: it never sees one. lost: this login ended a wait because of an error line, so its own wait stays (nextLogin). early: an email that went out ended a pause (lookAgain in health/checks.js), and the login failed all the same
const PAUSES = [1, 5, 15].map((minutes) => minutes * 60 * 1000), QUIET_MS = 16 * 60 * 1000, loginOf = ({ code }) => (code === 'not-sent' ? 'ready' : code); // a minute more than the longest pause, else an open page that asks all the time would look quiet
let newest = null;
function keep(answer) {
    const same = newest && newest.mark === answer.mark && loginOf(newest) === loginOf(answer) && answer.at >= newest.at && answer.at - newest.at < QUIET_MS;
    if (!newest || newest.mark !== answer.mark || answer.nr > newest.nr) newest = { ...answer, again: same ? newest.again + (answer.background || answer.code === 'unreachable' ? 0 : 1) : 0, early: Boolean(answer.early || (same && newest.early)) };
}
// From when a new login can be made, or null: now. An answer from later than now says nothing, because the clock was set back. lost: when an email last lost its connection to the mail server. After that the last answer can be wrong, so one login has to wait only a minute
function nextLogin(check, now = Date.now(), lost = 0) {
    const next = check && check.file !== 'not-set-up' && check.at - now < PAUSES[0] ? check.at + PAUSES[lost > check.at && !check.lost ? 0 : Math.min(check.again, PAUSES.length - 1)] : 0;
    return next > now ? new Date(next).toISOString() : null;
}
function newestCheck() {
    const file = ofFile();
    return newest && newest.file === file && newest.mark === store().emailConfigMark() ? newest : null;
}

// How the mail account stands now, for every page: { code, fault, enter (the account has to be entered again), status (as on
// System Health), at, words, nextAt (nextLogin), seenAt (when the database last said how the newest emails ended) }. The file is asked first, then the newest check. A login older than maxAgeMs shows nothing now
function current({ maxAgeMs = Infinity, now = Date.now(), lost = 0 } = {}) {
    const file = ofFile(), check = newestCheck();
    const say = (code, status, words = WORDS[code]) => ({ code, fault: isFault(code), enter: FILE_FAULTS.includes(code), status, at: check ? new Date(check.at).toISOString() : null, words, nextAt: nextLogin(check, now, lost), seenAt: check?.seenAt ? new Date(check.seenAt).toISOString() : null });
    if (check) return file === 'set' && Math.abs(now - check.at) > maxAgeMs ? say('too-old', 'unknown') : say(check.code, check.status, check.words);
    return FILE_FAULTS.includes(file) ? say(file, 'warn') : say('not-checked', 'unknown'); // warn: this server may still hold a login that works
}

// The code of an answer that was saved as { status, summary } only: a row of health_check_results, a step of a visitor check,
// the evidence of an incident. Before December 2026 an account that was not set up was saved as unknown, whatever its words were
const SAID = [[/log in/i, 'refused'], [/reach/i, 'unreachable'], [/later/i, 'later'], [/certificate/i, 'certificate']];
function ofRow({ status, summary } = {}) {
    const said = String(summary || ''), named = Object.keys(WORDS).find((code) => code !== 'other' && said.includes(WORDS[code]));
    const code = status === 'ok' ? 'ready' : status === 'unknown' ? (['not-checked', 'too-old'].includes(named) ? named : 'not-set-up')
        : named || (SAID.find(([word]) => word.test(said)) || [null, 'other'])[1];
    return { code, fault: isFault(code), words: WORDS[code] };
}

module.exports = { ofFile, whenEmpty, flagsForVisitors, missingIn, providerOf, NEEDS, WORDS, FILE_FAULTS, keep, forget: () => { newest = null; }, newestCheck, nextLogin, current, ofRow };
// <Jun Kai end>
