// Owner: Role 3, Jun Kai.
// The state of the mail account in one place: ofFile() reads its settings file alone, without a login or the database, so it
// is quick enough for every sign off. current() adds the newest answer of the mail check, for the pages and the incidents.
// The codes are explained in docs/features/email.md. No value of the file ever leaves this module.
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
    incomplete: 'The saved mail account is not complete', 'not-checked': 'Not checked yet', 'too-old': 'Not checked recently', ready: 'Ready to send', ...FAULTS
};
const FILE_FAULTS = ['gone', 'unreadable', 'incomplete'];
const isFault = (code) => FILE_FAULTS.includes(code) || Object.hasOwn(FAULTS, code);

// The newest answer of the mail check (health/checks.js), whoever asked for it: { mark, file, nr, at, code, status, words, check }.
// It only counts for the file it was about, so a login of one account says nothing about the next one. nr: the checks in the
// order they began, because a slow one can end after a newer one
let newest = null;
function keep(answer) {
    if (!newest || newest.mark !== answer.mark || answer.nr > newest.nr) newest = answer;
}
function newestCheck() {
    const file = ofFile();
    return newest && newest.file === file && newest.mark === store().emailConfigMark() ? newest : null;
}

// How the mail account stands now, for every page: { code, fault, status, at, words }. The file is asked first, then the
// newest check. status is the one of System Health: ok, warn, down, off or unknown. maxAgeMs: a login older than this
// does not show the state now
function current({ maxAgeMs = Infinity, now = Date.now() } = {}) {
    const file = ofFile(), check = newestCheck();
    const say = (code, status, words = WORDS[code]) => ({ code, fault: isFault(code), status, at: check ? new Date(check.at).toISOString() : null, words });
    if (check) return file === 'set' && Math.abs(now - check.at) > maxAgeMs ? say('too-old', 'unknown') : say(check.code, check.status, check.words);
    // the file is enough to know of a fault, but not whether this server still holds a login that works
    return FILE_FAULTS.includes(file) ? say(file, 'warn') : say('not-checked', 'unknown');
}

// The code of an answer that was saved as { status, summary } only: a row of health_check_results, a step of a visitor check
// or the evidence of an incident. The one place that reads words. Before December 2026 an account that was not set up was
// saved as unknown, whatever its words were
const SAID = [[/log in/i, 'refused'], [/reach/i, 'unreachable'], [/later/i, 'later'], [/certificate/i, 'certificate']];
function ofRow({ status, summary } = {}) {
    const said = String(summary || ''), named = Object.keys(WORDS).find((code) => code !== 'other' && said.includes(WORDS[code]));
    const code = status === 'ok' ? 'ready' : status === 'unknown' ? (['not-checked', 'too-old'].includes(named) ? named : 'not-set-up')
        : named || (SAID.find(([word]) => word.test(said)) || [null, 'other'])[1];
    return { code, fault: isFault(code), words: WORDS[code] };
}

module.exports = { ofFile, whenEmpty, flagsForVisitors, missingIn, providerOf, NEEDS, WORDS, FILE_FAULTS, keep, newestCheck, current, ofRow };
// <Jun Kai end>
