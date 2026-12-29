// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Two admins with the Mail Account page open: a save that started from an older state of the account is not taken, like on
// Operating Hours (docs/features/email.md). The account is one login, so it is never put together from the values of two people.
// The page only gets the account with its password masked, also here
const { createHash } = require('crypto');
const configStore = require('./configStore');

const PARTS = ['provider', 'senderEmail', 'gmail.user', 'gmail.pass', 'outlook.user', 'outlook.pass', 'custom.host', 'custom.port', 'custom.secure', 'custom.user', 'custom.pass'];
const MASK = '********';
const at = (cfg, name) => String(name.split('.').reduce((value, key) => value?.[key], cfg) ?? '');
// Tells a new password from the old one, which the masked values cannot: another text after each save. It is made from the file's number,
// size and times, never from what is in it
const signNow = () => createHash('sha256').update(String(configStore.emailConfigMark())).digest('hex');

let last = null; // the newest save of this server: { sign, who, at }
const noteSave = (who) => { last = { sign: signNow(), who, at: new Date().toISOString() }; };

// What the page is given, and sends back as seen. by: who saved the account last, null when that is not known. problem: what is wrong with
// its file, null when it could be read
function forPage() {
    const sign = signNow(); // before the read, so a save in between counts as newer
    return { config: configStore.getSafeEmailConfig(), sign, by: last && last.sign === sign ? { who: last.who, at: last.at } : null, problem: noFile() ? configStore.emailConfigProblem() : null };
}

// A file that cannot be read now says nothing about what somebody saved, so it is no newer account
const noFile = () => ['damaged', 'unreadable', 'gone'].includes(configStore.emailConfigState());
// the password that a page sends for the provider it chose
const passOf = (body, provider = '') => { const own = String(body.provider ?? provider).toLowerCase(); return ['gmail', 'outlook', 'custom'].includes(own) ? body[own]?.pass : undefined; };
// Is the account another one now than the page had. Another password only counts when this page has a new one too, else the one that
// was saved stays. body: the save, or nothing for a test
function isOlder(seen, body = {}) {
    const now = forPage(), pass = passOf(body, now.config.provider);
    return !noFile() && (PARTS.some((name) => at(seen.config, name) !== at(now.config, name)) || Boolean(pass && pass !== MASK && seen.sign !== now.sign));
}

const OLD_PAGE = 'This page is older than the last update of the kiosk, so nothing was changed. Load it again (F5), then make the change once more.';
const CHANGED = 'Not saved: the mail account was changed after this page had read it.';
const senderNow = () => { const { config } = forPage(); return config.senderEmail || config[config.provider]?.user || ''; };
// the answer to a save that is not taken: the account of now, which the page shows then, or what is wrong with its file
function refuse(res, more = '') {
    const now = forPage();
    res.status(409).json(noFile() ? { success: false, error: `Not saved. ${configStore.emailConfigProblem()}${more}` } : { success: false, changed: true, error: CHANGED, ...now });
    return true;
}
// gives true when the save is not taken, and has answered it then
function refused(res, body) {
    if (body.seen && typeof body.seen === 'object') {
        // no password was typed, so the saved one is meant, and it cannot be read now. A file that another program holds open can be read again later
        if (forPage().problem && [undefined, '', MASK].includes(passOf(body))) return refuse(res, configStore.emailConfigState() === 'unreadable' ? '' : ' To save the account new, type its password too.');
        return isOlder(body.seen, body) && refuse(res);
    }
    res.status(409).json({ success: false, error: OLD_PAGE });
    return true;
}
module.exports = { forPage, noteSave, isOlder, senderNow, refuse, refused };
// <Jun Kai end>
